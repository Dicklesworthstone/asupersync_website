/**
 * Which asupersync a build of the engine came from: the release tag engine/build.sh exports, the commit
 * that tag names, a hash of engine/wasi.patch, and a hash of the engine's own sources. engine/build.sh
 * records it beside the module, and the site's build warns when the engine is older than its inputs.
 *
 * `bun src/stamp.ts <file>` writes the current stamp to <file> (engine/build.sh does this).
 * ASUPERSYNC_ROOT and ASUPERSYNC_TAG override the checkout and the tag, as they do for build.sh.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const web = resolve(import.meta.dir, "..");
const engine = join(web, "engine");

/** The stamp engine/build.sh wrote beside the module it built. */
export const engineStampFile = join(engine, "dist", "asup-web.stamp");

/** The tag build.sh builds against: ASUPERSYNC_TAG, else build.sh's own default (its one source of truth). */
export function engineTag(): string {
  const fromEnv = process.env.ASUPERSYNC_TAG;
  if (fromEnv) return fromEnv;
  const script = readFileSync(join(engine, "build.sh"), "utf8");
  const tag = /\$\{ASUPERSYNC_TAG:-([^}]+)\}/.exec(script)?.[1];
  if (!tag) throw Error("stamp: engine/build.sh no longer names a default ASUPERSYNC_TAG");
  return tag;
}

/** The asupersync checkout build.sh exports from. */
export function asupersyncRoot(): string {
  return process.env.ASUPERSYNC_ROOT ?? resolve(web, "../../asupersync");
}

/** Read-only git: other agents work in the asupersync checkout, so never take its index lock. */
function git(repo: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", repo, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  return run.success ? run.stdout.toString().trim() : "";
}

const short = (text: string | Uint8Array) => Bun.hash(text).toString(16).padStart(16, "0").slice(0, 12);
const read = (file: string) => (existsSync(file) ? readFileSync(file) : new Uint8Array());

/** `asupersync <tag> <commit> patch <hash> engine <hash>`, for the inputs as they are now. */
export function engineStamp(): string {
  const tag = engineTag();
  const commit = git(asupersyncRoot(), "rev-parse", "--verify", "-q", `${tag}^{commit}`).slice(0, 12) || "unknown";
  const patchFile = join(engine, "wasi.patch");
  const patch = existsSync(patchFile) ? short(readFileSync(patchFile)) : "none";
  // The engine's own inputs: a changed scenario or dependency is as much a new engine as a new tag.
  const sources = ["Cargo.toml", "Cargo.lock", "src/main.rs"]
    .map((f) => `${f}\n${new TextDecoder().decode(read(join(engine, f)))}`)
    .join("\n");
  return `asupersync ${tag} ${commit} patch ${patch} engine ${short(sources)}`;
}

/** The stamp recorded with the built engine, or "" if there is none. */
export function recordedEngineStamp(file = engineStampFile): string {
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

/**
 * A sentence for the site's build to print when engine/dist/asup-web.wasm was built from other inputs
 * than the current ones (another tag, commit, patch or engine source), or null when it is current.
 */
export function engineStampWarning(file = engineStampFile): string | null {
  const now = engineStamp();
  const recorded = recordedEngineStamp(file);
  return recorded === now
    ? null
    : `The engine was built from ${recorded || "(no stamp recorded)"}; its inputs are now ${now}. Run \`bun run engine\` to rebuild it.`;
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) throw Error("usage: bun src/stamp.ts <file>");
  writeFileSync(file, `${engineStamp()}\n`);
}
