#!/usr/bin/env bash
# Build the site's engine into engine/dist/asup-web.wasm: asupersync's real lab runtime, at a release
# tag, compiled to a WASI preview1 command (one JSON request on stdin, one JSON response on stdout).
#
#   ASUPERSYNC_ROOT=<dir>  the asupersync checkout to export the tag from (default: <web>/../../asupersync)
#   ASUPERSYNC_TAG=<tag>   the release to build against (default below; bump it here)
#   TARGET_DIR=<dir>       cargo's target directory (default: engine/target)
#
# The asupersync checkout is only read (`git archive`), never modified: the tag is exported into
# engine/target/asupersync-<tag>/, engine/wasi.patch is applied to that copy, and engine/Cargo.toml
# depends on it through the engine/target/asupersync symlink. Nothing is ever deleted.
set -euo pipefail
export GIT_OPTIONAL_LOCKS=0

here="$(cd "$(dirname "$0")" && pwd)"
web="$(cd "$here/.." && pwd)"
root="${ASUPERSYNC_ROOT:-$web/../../asupersync}"
tag="${ASUPERSYNC_TAG:-v0.7.0}"
copy="$here/target/asupersync-$tag"
patch="$here/wasi.patch"
target="${TARGET_DIR:-$here/target}"
mkdir -p "$here/target"

# 1. Export the tag, once. Only what a build of the `asupersync` package needs: its own sources, the
#    files its targets and include_str!s name, and the workspace members Cargo loads with it.
if [ ! -d "$copy" ]; then
  [ -d "$root" ] || { echo "build.sh: no asupersync checkout at $root (set ASUPERSYNC_ROOT)" >&2; exit 1; }
  git -C "$root" rev-parse -q --verify "refs/tags/$tag" >/dev/null ||
    { echo "build.sh: tag $tag is not in $root (git -C $root fetch --tags?)" >&2; exit 1; }
  wanted=(Cargo.toml Cargo.lock build.rs README.md LICENSE rust-toolchain.toml assets src examples tests
    benches scripts franken_kernel franken_decision franken_evidence asupersync-macros
    asupersync-browser-core asupersync-tokio-compat asupersync-zstd conformance frankenlab drop_unwrap_finder)
  paths=()
  for p in "${wanted[@]}"; do
    [ -n "$(git -C "$root" ls-tree --name-only "$tag" -- "$p")" ] && paths+=("$p")
  done
  # Extract beside the final name and rename when complete, so an interrupted export is never reused.
  mkdir -p "$copy.partial"
  git -C "$root" archive --format=tar "$tag" -- "${paths[@]}" | tar -x -C "$copy.partial"
  mv "$copy.partial" "$copy"
  echo "build.sh: exported $tag ($(git -C "$root" rev-parse --short=12 "$tag^{commit}")) to $copy"
fi

# 2. Apply wasi.patch unless it is already in. git must not find the website's repository above the
#    copy (it would read the patch's paths relative to that repository), hence the ceiling.
ceiling="$(cd "$here/target" && pwd -P)"
apply() { GIT_CEILING_DIRECTORIES="$ceiling" git -C "$copy" apply "$@" "$patch"; }
if apply --reverse --check 2>/dev/null; then
  :
elif apply --check 2>/dev/null; then
  apply
  echo "build.sh: applied wasi.patch to $copy"
else
  echo "build.sh: engine/wasi.patch neither applies to $copy nor is already applied there." >&2
  echo "          Regenerate the patch for $tag, or export a fresh copy under a new directory name." >&2
  apply --check || true
  exit 1
fi

# 3. A stable name for Cargo.toml's path dependency.
ln -sfn "asupersync-$tag" "$here/target/asupersync"

# 4. Build on the toolchain the tag pins, for wasm32-wasip1, the way frankentorch's engine is built.
toolchain="$(sed -n 's/^channel *= *"\(.*\)"/\1/p' "$copy/rust-toolchain.toml")"
rustup target list --installed --toolchain "$toolchain" | grep -qx wasm32-wasip1 ||
  rustup target add wasm32-wasip1 --toolchain "$toolchain"
build=(cargo build --manifest-path "$here/Cargo.toml" --target-dir "$target" --release
  --target wasm32-wasip1 --bin asup-web)
if command -v rch >/dev/null 2>&1; then
  # The wasm target is installed on this machine, not on the rch workers. rch builds a project
  # outside its canonical root on the local lane, so the build runs from a neutral directory.
  (cd "${TMPDIR:-/tmp}" && RUSTUP_TOOLCHAIN="$toolchain" rch exec -- "${build[@]}")
else
  RUSTUP_TOOLCHAIN="$toolchain" "${build[@]}"
fi

mkdir -p "$here/dist"
cp "$target/wasm32-wasip1/release/asup-web.wasm" "$here/dist/asup-web.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Os --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
    --enable-mutable-globals "$here/dist/asup-web.wasm" -o "$here/dist/asup-web.wasm"
else
  echo "build.sh: wasm-opt not found; shipping the unoptimized module" >&2
fi
# Which asupersync tag, commit and patch this engine came from; `bun run build` warns when they move on.
ASUPERSYNC_ROOT="$root" ASUPERSYNC_TAG="$tag" bun "$web/src/stamp.ts" "$here/dist/asup-web.stamp"
ls -l "$here/dist/asup-web.wasm"
cat "$here/dist/asup-web.stamp"
