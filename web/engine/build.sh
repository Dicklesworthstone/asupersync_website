#!/usr/bin/env bash
# Build the site's engine into engine/dist/asup-web.wasm: asupersync's real lab runtime, at a release
# tag, compiled to a WASI preview1 command (one JSON request on stdin, one JSON response on stdout).
#
#   ASUPERSYNC_ROOT=<dir>  the asupersync checkout to export the tag from (default: <web>/../../asupersync)
#   ASUPERSYNC_TAG=<tag>   the release to build against (default below; bump it here)
#   TARGET_DIR=<dir>       cargo's target directory (default: engine/target)
#
# The asupersync checkout is only read (`git rev-parse`, `ls-tree`, `archive`), never modified. The
# tag is exported, with engine/wasi.patch applied, into engine/target/asupersync-<tag>-<commit>-<patch>/,
# a name for exactly what it holds: a moved tag or an edited patch gets a fresh copy rather than a
# stale one. engine/Cargo.toml depends on it through the engine/target/asupersync symlink. Nothing is
# ever deleted; copies from older inputs stay in engine/target/ until you remove them.
set -euo pipefail
export GIT_OPTIONAL_LOCKS=0

fail() {
  printf 'build.sh: %s\n' "$@" >&2
  exit 1
}

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
web="$(cd "$here/.." && pwd)"
root="${ASUPERSYNC_ROOT:-$web/../../asupersync}"
tag="${ASUPERSYNC_TAG:-v0.7.0}"
patch="$here/wasi.patch"
target="${TARGET_DIR:-$here/target}"

# Absolute paths: the build below runs from another directory.
root="$(cd "$root" 2>/dev/null && pwd)" || fail "no asupersync checkout at ${ASUPERSYNC_ROOT:-$web/../../asupersync} (set ASUPERSYNC_ROOT)"
mkdir -p "$here/target" "$here/dist" "$target"
target="$(cd "$target" && pwd)"
[ -f "$patch" ] || fail "missing $patch"

# 1. What to build: the commit the tag names, and the patch as it is now.
git -C "$root" rev-parse --git-dir >/dev/null 2>&1 || fail "$root is not a git checkout (set ASUPERSYNC_ROOT)"
commit="$(git -C "$root" rev-parse -q --verify "refs/tags/$tag^{commit}")" ||
  fail "tag $tag is not in $root (git -C \"$root\" fetch --tags?)"
patch_id="$(git hash-object --no-filters "$patch")"
name="asupersync-${tag//\//-}-${commit:0:12}-p${patch_id:0:12}"
copy="$here/target/$name"

# 2. Export the tag and apply the patch, once per name. Only what a build of the `asupersync` package
#    needs: its own sources, the files its targets and include_str!s name, and the workspace members
#    Cargo loads with it. Both happen beside the final name, which the copy takes only when both are
#    done, so an interrupted run is never reused (and a leftover is extracted over, file by file).
if [ ! -d "$copy" ]; then
  wanted=(Cargo.toml Cargo.lock build.rs README.md LICENSE rust-toolchain.toml assets src examples tests
    benches scripts franken_kernel franken_decision franken_evidence asupersync-macros
    asupersync-browser-core asupersync-tokio-compat asupersync-zstd conformance frankenlab drop_unwrap_finder)
  paths=()
  for p in "${wanted[@]}"; do
    if [ -n "$(git -C "$root" ls-tree --name-only "$commit" -- "$p")" ]; then paths+=("$p"); fi
  done
  [ "${#paths[@]}" -gt 0 ] || fail "$tag has none of the files the build needs"
  partial="$copy.partial"
  mkdir -p "$partial"
  # tar can stop at the archive's end marker before git has written its trailing padding; the cat
  # drains the rest, so git never dies of SIGPIPE (which pipefail would report as a failure).
  git -C "$root" archive --format=tar "$commit" -- "${paths[@]}" | { tar -x -C "$partial" && cat >/dev/null; } ||
    fail "could not export $tag from $root"

  # The patch, unless the release already has it. git must not find the website's repository above
  # the copy (it would read the patch's paths relative to that repository), hence the ceiling.
  ceiling="$(cd "$here/target" && pwd -P)"
  apply() { GIT_CEILING_DIRECTORIES="$ceiling" git -C "$partial" apply "$@" "$patch"; }
  if apply --reverse --check 2>/dev/null; then
    echo "build.sh: $tag already contains engine/wasi.patch; building it as released"
  elif apply --check 2>/dev/null; then
    apply
  else
    apply --check || true
    fail "engine/wasi.patch neither applies to $tag nor is already in it; regenerate the patch for $tag"
  fi
  mv "$partial" "$copy"
  echo "build.sh: exported $tag ($commit) with engine/wasi.patch to $copy"
fi

# 3. A stable name for Cargo.toml's path dependency.
ln -sfn "$name" "$here/target/asupersync"

# 4. What the module is about to be built from (see src/stamp.ts), to record beside it.
stamp() { ASUPERSYNC_ROOT="$root" ASUPERSYNC_TAG="$tag" bun "$web/src/stamp.ts"; }
before="$(stamp)"

# 5. Build on the toolchain the tag pins, for wasm32-wasip1, the way frankentorch's engine is built.
[ -f "$copy/rust-toolchain.toml" ] || fail "$tag has no rust-toolchain.toml"
toolchain="$(sed -n 's/^channel *= *"\(.*\)"/\1/p' "$copy/rust-toolchain.toml")"
[ -n "$toolchain" ] || fail "no channel in $copy/rust-toolchain.toml"
# grep reads all of rustup's output (no -q), so pipefail never sees rustup die of SIGPIPE.
if ! rustup target list --installed --toolchain "$toolchain" | grep -x wasm32-wasip1 >/dev/null; then
  rustup target add wasm32-wasip1 --toolchain "$toolchain"
fi
build=(cargo build --manifest-path "$here/Cargo.toml" --target-dir "$target" --release
  --target wasm32-wasip1 --bin asup-web)
if command -v rch >/dev/null 2>&1; then
  # The wasm target is installed on this machine, not on the rch workers. rch builds a project
  # outside its canonical root on the local lane, so the build runs from a neutral directory.
  (cd "${TMPDIR:-/tmp}" && RUSTUP_TOOLCHAIN="$toolchain" rch exec -- "${build[@]}")
else
  RUSTUP_TOOLCHAIN="$toolchain" "${build[@]}"
fi

# 6. The module, then its stamp, each replacing the old one only once it is complete.
next="$here/dist/asup-web.wasm.next"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Os --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
    --enable-mutable-globals "$target/wasm32-wasip1/release/asup-web.wasm" -o "$next"
else
  echo "build.sh: wasm-opt not found; shipping the unoptimized module" >&2
  cp "$target/wasm32-wasip1/release/asup-web.wasm" "$next"
fi
mv -f "$next" "$here/dist/asup-web.wasm"
# Which asupersync tag, commit and patch, and which engine sources, the module came from; `bun run
# build` warns when they move on. Inputs edited during the build may or may not be in the module, so
# the stamp keeps the ones it started from, and the site's build will ask for another run.
after="$(stamp)"
printf '%s\n' "$before" >"$here/dist/asup-web.stamp"
[ "$before" = "$after" ] ||
  echo "build.sh: the engine's inputs changed during the build; run it again" >&2
ls -l "$here/dist/asup-web.wasm"
cat "$here/dist/asup-web.stamp"
