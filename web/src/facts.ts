/**
 * Numbers about asupersync, read from a checkout of the repository when the site is built, so a count on
 * the page cannot drift from the code. The build stops if a pattern stops matching or a count falls below
 * its floor. The checkout is ../../asupersync beside this repository, or ASUPERSYNC_ROOT.
 *
 * Counts are of what is in the source tree (test functions, fuzz targets, theorems), never of a test run.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(process.env.ASUPERSYNC_ROOT ?? join(import.meta.dir, "../../../asupersync"));
if (!existsSync(join(root, "Cargo.toml"))) throw Error(`facts: no asupersync checkout at ${root}; set ASUPERSYNC_ROOT`);

/** Runs git in the checkout without taking its index lock (other work may be going on there). */
function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", root, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  if (!run.success) throw Error(`facts: git ${args.join(" ")} failed: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}
const read = (path: string) => readFileSync(join(root, path), "utf8");
const json = <T>(path: string) => JSON.parse(read(path)) as T;
const count = (text: string) => text.split("\n").filter(Boolean).length;
function floor(value: number, what: string, min: number) {
  if (!(value >= min)) throw Error(`facts: expected at least ${min} ${what}, found ${value}. Did the repository change shape?`);
  return value;
}
function one(text: string, re: RegExp, what: string): string {
  const m = text.match(re);
  if (!m?.[1]) throw Error(`facts: couldn't find ${what}`);
  return m[1];
}
/** The variants of a Rust enum, in declaration order. */
function variants(path: string, name: string): string[] {
  const text = atRelease(path);
  const at = text.indexOf(`pub enum ${name} {`);
  if (at < 0) throw Error(`facts: no enum ${name} in ${path}`);
  const body = text.slice(at, text.indexOf("\n}", at));
  return [...body.matchAll(/^ {4}([A-Z]\w*)\b/gm)].map((m) => m[1]!);
}
export const fmt = (n: number) => n.toLocaleString("en-US");

/* ---------- The release and the history ---------- */
const cargo = read("Cargo.toml");
// The release the site describes: the highest vX.Y.Z tag, pre-releases left out. Main's Cargo.toml may
// already name the next version before it ships, so the version on the page comes from the tag.
const tagName = git("tag", "--list", "v[0-9]*", "--sort=-v:refname")
  .split("\n")
  .find((t) => /^v\d+\.\d+\.\d+$/.test(t));
if (!tagName) throw Error("facts: the checkout has no vX.Y.Z release tag");
export const release = { tag: tagName, date: git("for-each-ref", "--format=%(creatordate:short)", `refs/tags/${tagName}`).trim() };
export const version = tagName.slice(1);
export const head = git("rev-parse", "--short=9", "HEAD").trim();
export const headDate = git("log", "-1", "--format=%cs").trim();
export const commits = floor(Number(git("rev-list", "--count", "HEAD")), "commits", 20000);
export const firstDate = git("log", "--reverse", "--format=%cs").split("\n")[0]!;
export const sinceRelease = Number(git("rev-list", "--count", `${release.tag}..HEAD`));
export const tags = count(git("tag"));

/** A file as it is at the release the site describes: code shown on the page comes from there. */
export const atRelease = (path: string) => git("show", `${release.tag}:${path}`);
const releaseReadme = atRelease("README.md");
/**
 * The first fenced block in the release's README after the line `after` (a heading or bold label). The
 * README's Rust samples compile as doctests unless fenced `rust,ignore`, so `compiles` asks for one of those.
 */
export function readmeBlock(after: string, o: { compiles?: boolean; nth?: number } = {}): string {
  const at = releaseReadme.indexOf(after);
  if (at < 0) throw Error(`facts: the ${release.tag} README has no "${after}"`);
  const re = /```([\w,]*)\n([\s\S]*?)```/g;
  re.lastIndex = at;
  let m: RegExpExecArray | null;
  let seen = 0;
  while ((m = re.exec(releaseReadme))) {
    if (seen++ < (o.nth ?? 0)) continue;
    if (o.compiles && m[1] !== "rust") throw Error(`facts: the block after "${after}" is \`${m[1]}\`, not a compiled \`rust\` sample`);
    return m[2]!.replace(/\n$/, "");
  }
  throw Error(`facts: no code block after "${after}"`);
}

/**
 * The lines of `text` from the first containing `from` through the first after it containing `to`,
 * dedented. The build stops if either is missing, so an excerpt can't silently drift from its file.
 */
export function between(text: string, from: string, to: string): string {
  const lines = text.split("\n");
  const a = lines.findIndex((l) => l.includes(from));
  const b = lines.findIndex((l, i) => i >= a && l.includes(to));
  if (a < 0 || b < 0) throw Error(`facts: no excerpt from "${from}" to "${to}"`);
  const part = lines.slice(a, b + 1);
  const indent = Math.min(...part.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length));
  return part.map((l) => l.slice(indent)).join("\n");
}

/** The workspace's crates, and the ones published to crates.io (no `publish = false`). */
const members = [...one(cargo, /\[workspace\][\s\S]*?members = \[([\s\S]*?)\]/, "workspace members").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
export const crates = members.map((dir) => {
  const toml = read(join(dir, "Cargo.toml"));
  return { dir, name: one(toml, /^name = "([^"]+)"/m, `${dir}'s name`), published: !/^publish = false/m.test(toml) };
});
export const published = floor(crates.filter((c) => c.published).length, "published crates", 8);

/* ---------- Size ---------- */
export const tests = floor(count(git("grep", "-h", "-E", "^[[:space:]]*#\\[test\\]", "--", "*.rs")), "test functions", 40000);
export const fuzzTargets = floor(count(git("ls-files", "fuzz/fuzz_targets/*.rs")), "fuzz targets", 500);
export const examples = floor(git("ls-files", "examples/*.rs").split("\n").filter((f) => f && f.split("/").length === 2).length, "examples", 10);
export const errorCodes = floor(count(git("ls-files", "docs/error_codes/ASUP-E*.md")), "error codes", 40);
export const features = floor(
  one(cargo, /^\[features\]\n([\s\S]*?)\n\[/m, "the feature table").split("\n").filter((l) => /^[a-z0-9_-]+ *=/.test(l)).length,
  "cargo features",
  50,
);
/** The cargo features of the release, by name. */
export const releaseFeatures = new Set(
  one(atRelease("Cargo.toml"), /^\[features\]\n([\s\S]*?)\n\[/m, "the release's feature table")
    .split("\n")
    .map((l) => l.match(/^([a-z0-9_-]+) *=/)?.[1])
    .filter((x): x is string => !!x),
);
/** Lines of Rust in each top-level module of src/, tests kept in their own files left out. */
export const modules = (() => {
  const files = git("ls-files", "src").split("\n").filter((f) => f.endsWith(".rs") && !/_tests?\.rs$|\/tests?\//.test(f));
  const sizes = new Map<string, number>();
  for (const f of files) {
    const parts = f.split("/");
    const name = parts.length > 2 ? parts[1]! : parts[1]!.replace(/\.rs$/, "");
    const text = read(f);
    sizes.set(name, (sizes.get(name) ?? 0) + text.split("\n").length);
  }
  return [...sizes].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines);
})();
export const srcLines = floor(modules.reduce((s, m) => s + m.lines, 0), "lines in src", 1_000_000);

/* ---------- The lab's oracles ---------- */
// The runtime's vocabulary (oracles, cancel kinds, obligation kinds) as released; counts of the tree as it is today.
const registry = atRelease("src/lab/oracle/registry.rs");
const names = new Map([...registry.matchAll(/pub const (INVARIANT_\w+): &str = "([^"]+)";/g)].map((m) => [m[1]!, m[2]!]));
function oracleList(list: string) {
  const body = one(registry, new RegExp(`pub const ${list}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`), list);
  // Entries behind a feature (the FABRIC messaging oracles) aren't in a default build.
  return body
    .split("\n")
    .map((l) => l.trim())
    .filter((l, i, all) => /^INVARIANT_\w+,$/.test(l) && !all[i - 1]?.startsWith("#[cfg"))
    .map((l) => {
      const n = names.get(l.slice(0, -1));
      if (!n) throw Error(`facts: oracle ${l} has no name`);
      return n;
    });
}
/** Each oracle's description, from the registry's descriptors. */
const described = new Map(
  [...registry.matchAll(/OracleDescriptor \{\s*name: (INVARIANT_\w+),\s*invariant: "([^"]*)",\s*description: "([^"]*)"/g)].map((m) => [
    names.get(m[1]!)!,
    { invariant: m[2]!, description: m[3]! },
  ]),
);
export const oracles = { all: oracleList("ALL_REPORTED_ORACLE_NAMES"), fed: oracleList("LAB_RUNTIME_FED_ORACLE_NAMES") };
export const oracleText = (name: string) => {
  const d = described.get(name);
  if (!d) throw Error(`facts: oracle ${name} has no descriptor`);
  return d;
};
for (const n of oracles.all) oracleText(n);
floor(oracles.all.length, "reported oracles", 20);
floor(oracles.fed.length, "fed oracles", 10);
for (const f of oracles.fed) if (!oracles.all.includes(f)) throw Error(`facts: fed oracle ${f} isn't reported`);

/* ---------- The model and the proofs ---------- */
const lean = read("formal/lean/Asupersync.lean");
export const leanTheorems = floor((lean.match(/^(?:theorem|lemma) /gm) ?? []).length, "Lean theorems", 150);
export const leanSorry = (lean.match(/\bsorry\b/g) ?? []).length;
export const leanVersion = one(read("formal/lean/lean-toolchain"), /lean4:v?([\d.]+)/, "the Lean version");
type LeanInvariant = { id: string; name: string; lean_status: string; lean_theorems: string[] };
export const leanInvariants = json<{ invariants: LeanInvariant[] }>("formal/lean/coverage/invariant_status_inventory.json").invariants.map((i) => ({
  name: i.name,
  status: i.lean_status,
  theorems: i.lean_theorems.length,
}));
floor(leanInvariants.length, "Lean invariants", 6);
const tlc = json<{ status: string; distinct_states: string; violations: number; invariants_checked: string[] }>("formal/tla/output/result.json");
if (tlc.status !== "pass") throw Error(`facts: the recorded TLC run is "${tlc.status}", not a pass`);
/** The bound TLC checked within: how many tasks, regions and obligations the configuration allows. */
const tlaConfig = read("formal/tla/Asupersync_MC.cfg");
const tlaSize = (name: string) => one(tlaConfig, new RegExp(`^\\s*${name} = \\{([^}]*)\\}`, "m"), `${name} in Asupersync_MC.cfg`).split(",").length;
export const tla = {
  states: Number(tlc.distinct_states),
  violations: tlc.violations,
  invariants: tlc.invariants_checked,
  bound: { tasks: tlaSize("TaskIds"), regions: tlaSize("RegionIds"), obligations: tlaSize("ObligationIds") },
};
/** The independent HTTP/2 run the page quotes, checked against its note. */
const h2 = read("conformance/http2_h2spec.md");
if (!/passed all 147 cases with zero skips/.test(h2)) throw Error("facts: conformance/http2_h2spec.md no longer records 147 of 147 cases passing");
export const h2spec = { passed: 147, total: 147, version: one(h2, /h2spec v([\d.]+)/, "the h2spec version"), date: one(h2, /^Updated: (\d{4}-\d\d-\d\d)/m, "the h2spec date") };
export const conformanceModules = floor((read("tests/conformance/mod.rs").match(/^\s*pub mod /gm) ?? []).length, "conformance modules", 50);
const ledger = json<{ summary: { boundary_rows: number; operation_count: number } }>("artifacts/unsafe_boundary_ledger_v1.json").summary;
export const unsafeLedger = { rows: ledger.boundary_rows, operations: ledger.operation_count };
/** Crates whose root says `#![forbid(unsafe_code)]`, and the main crate's own policy. */
export const forbidUnsafe = crates.filter((c) => {
  const lib = join(c.dir, "src/lib.rs");
  return existsSync(join(root, lib)) && /^#!\[forbid\(unsafe_code\)\]/m.test(read(lib));
}).map((c) => c.name);
if (!/^#!\[deny\(unsafe_code\)\]/m.test(read("src/lib.rs"))) throw Error("facts: src/lib.rs no longer denies unsafe code");

/* ---------- The vocabulary the figures draw with ---------- */
export const cancelKinds = variants("src/types/cancel.rs", "CancelKind");
floor(cancelKinds.length, "cancel kinds", 11);
/** Each cancel kind with the first line of its doc comment, as the source states it. */
export const cancelKindDocs = (() => {
  const text = atRelease("src/types/cancel.rs");
  const body = text.slice(text.indexOf("pub enum CancelKind {"), text.indexOf("\n}", text.indexOf("pub enum CancelKind {")));
  return cancelKinds.map((k) => {
    const m = body.match(new RegExp(`/// ([^\\n]+)\\n\\s*${k},`));
    if (!m) throw Error(`facts: CancelKind::${k} has no doc comment`);
    return { kind: k, doc: m[1]!.replace(/\s*\(§[^)]*\)/, "").replace(/\.$/, "") };
  });
})();
export const obligationKinds = variants("src/record/obligation.rs", "ObligationKind");

/* ---------- Measured against tokio (README) ---------- */
export interface BenchRow { what: string; ours: string; theirs: string; ratio: string }
function tableAfter(text: string, from: number): { rows: string[][]; end: number } {
  const start = text.indexOf("\n|", from);
  const lines: string[] = [];
  let at = start + 1;
  for (;;) {
    const nl = text.indexOf("\n", at);
    const line = text.slice(at, nl < 0 ? undefined : nl);
    if (!line.startsWith("|")) break;
    lines.push(line);
    at = nl + 1;
  }
  // Cells split on unescaped pipes only: code in a cell writes a pipe as `\|` (closures, `|cx|`).
  const rows = lines.slice(2).map((l) => l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()));
  return { rows, end: at };
}
// The tables come from the release's README too, so the measurements and the map describe what shipped.
const readme = releaseReadme;
const benchAt = readme.indexOf("### Measured against tokio");
if (benchAt < 0) throw Error("facts: README.md has no \"Measured against tokio\" section");
const benchIntro = readme.slice(benchAt, readme.indexOf("\n|", benchAt));
const micro = tableAfter(readme, benchAt);
const server = tableAfter(readme, micro.end);
const toRow = (r: string[]): BenchRow => ({ what: r[0]!.replaceAll("`", ""), ours: r[1]!, theirs: r[2]!, ratio: r[3]! });
export const bench = {
  date: one(benchIntro, /date was (\d{4}-\d\d-\d\d)/, "the benchmark date"),
  commit: one(benchIntro, /commit `([0-9a-f]+)`/, "the benchmark commit"),
  micro: micro.rows.map(toRow),
  server: server.rows.map(toRow),
};
if (bench.micro.length < 6 || bench.server.length < 3 || bench.micro.some((r) => !r.ratio.endsWith("×")))
  throw Error("facts: README.md's tokio tables changed shape");

/** The rows of the first table after `heading` in the release's README. */
export function releaseTable(heading: string): string[][] {
  const at = releaseReadme.indexOf(heading);
  if (at < 0) throw Error(`facts: the ${release.tag} README has no "${heading}"`);
  return tableAfter(releaseReadme, at).rows;
}

/* ---------- The ecosystem map (README) ---------- */
const mapAt = readme.indexOf("## Tokio Ecosystem Coverage Map");
export const coverage = tableAfter(readme, mapAt).rows.map((r) => ({
  area: r[0]!.replace(/\s*\(.*$/, ""),
  tokio: r[1]!.replaceAll("`", ""),
  status: r[3]!,
  // The leading word: some cells go on to qualify it at length ("Active transport/QPACK surfaces plus …").
  maturity: r[4]!.match(/^(Mature|Active|Early|N\/A)/)?.[1] ?? r[4]!.replace(/\s*\(.*$/, "").replace(/;.*$/, "").replaceAll("*", ""),
}));
floor(coverage.length, "rows in the ecosystem map", 20);
