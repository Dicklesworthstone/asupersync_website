/**
 * `bun run build`: the site in out/. Pages are rendered here; the facts are read from the asupersync
 * repository; the engine runs here too, so every live figure opens on a run the lab runtime actually made.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atp } from "./atp";
import * as facts from "./facts";
import { guide, missing } from "./guide";
import { home, homeNav } from "./home";
import { origin, shell, type Shell } from "./layout";
import {
  ACTOR_CLIENTS,
  ACTOR_CRASHES,
  FOUNTAIN,
  SWEEP,
  TWO_CITIES,
  WORDS,
  actorsRequest,
  breakerRequest,
  budgetRequest,
  exploreRequest,
  hedgeRequest,
  heroRequest,
  leakRequest,
  raceRequest,
  raptorqRequest,
  seedsRequest,
  stormRequest,
  superviseRequest,
  sweepRequest,
  wordsOf,
  wordsRequest,
  type ActorsRun,
  type BreakerRun,
  type BudgetRun,
  type ExploreRun,
  type HedgeRun,
  type HeroRun,
  type LeakRun,
  type RaceRun,
  type RaptorqRun,
  type SeedsRun,
  type StormRun,
  type SuperviseRun,
  type SweepRun,
  type SweepVariant,
  type WordsRun,
} from "./scenes";
import { engineStamp, recordedEngineStamp } from "./stamp";
import { runWasi } from "./wasi";

const root = resolve(import.meta.dir, "..");
const out = join(root, "out");
mkdirSync(out, { recursive: true });

function emit(path: string, data: string | Uint8Array) {
  const dest = join(out, path);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, data);
}
const hash = (data: string | Uint8Array) => Bun.hash(data).toString(16).padStart(16, "0").slice(0, 10);
const versions = new Map<string, string>();
/** Files moved under a hashed name (the fonts), by the address the sources use for them. */
const renamed = new Map<string, string>();
/** The address of a file in out/: its hashed name if it has one, else its path with its hash as a query. */
function asset(file: string) {
  const moved = renamed.get(file);
  if (moved) return moved;
  if (!versions.has(file)) versions.set(file, `${file}?v=${hash(readFileSync(join(out, file)))}`);
  return versions.get(file)!;
}
/** Emits data under a name that carries its hash, and returns the address. Anything under /assets/ is cached for good. */
function hashed(name: string, ext: string, data: string | Uint8Array) {
  const path = `/assets/${name}-${hash(data)}.${ext}`;
  emit(path, data);
  return path;
}

/* ---------- The engine, run here first ---------- */
const wasmPath = join(root, "engine/dist/asup-web.wasm");
if (!existsSync(wasmPath)) throw Error("engine/dist/asup-web.wasm is missing; run `bun run engine`");
const wasm = readFileSync(wasmPath);
const module = new WebAssembly.Module(wasm);
const built = recordedEngineStamp();
if (built !== engineStamp()) console.warn(`Warning: the engine was built from ${built || "(not recorded)"}; the sources are now ${engineStamp()}. Run \`bun run engine\` to rebuild it.`);
/** The release the engine was built from, as its stamp records it: what the live figures run. */
const engineRelease = built.split(" ")[1] ?? "";
if (!/^v\d+\.\d+\.\d+$/.test(engineRelease)) throw Error(`engine/dist/asup-web.stamp doesn't name the release it was built from (${built || "missing"}); run \`bun run engine\``);
if (engineRelease !== facts.release.tag)
  console.warn(`Warning: the page describes asupersync ${facts.release.tag}, but the engine runs ${engineRelease}. Rebuild it with ASUPERSYNC_TAG=${facts.release.tag} bun run engine.`);
let requests = 0;
async function engine<T>(req: { op: string; [k: string]: unknown }): Promise<T> {
  requests++;
  const res = JSON.parse(await runWasi(module, JSON.stringify(req)));
  if (res.error) throw Error(`engine ${req.op}: ${res.error}`);
  return res as T;
}
const t0 = performance.now();
const storm = await engine<StormRun>(stormRequest());
const hero = await engine<HeroRun>(heroRequest());
const race = await engine<RaceRun>(raceRequest());
const leak = { correct: await engine<LeakRun>(leakRequest("correct")), leaky: await engine<LeakRun>(leakRequest("leaky")) };
const explore = { bug: await engine<ExploreRun>(exploreRequest(false)), fixed: await engine<ExploreRun>(exploreRequest(true)) };
const seeds = await engine<SeedsRun>(seedsRequest());
const budget = await engine<BudgetRun>(budgetRequest());
const supervise = {
  one_for_one: await engine<SuperviseRun>(superviseRequest()),
  one_for_all: await engine<SuperviseRun>(superviseRequest(undefined, "one_for_all")),
  // Every run the figure's controls can ask for, so its status line keeps room for the longest.
  room: await Promise.all(
    ([1, 2, 5] as const).flatMap((n) => (["one_for_one", "one_for_all"] as const).map((policy) => engine<SuperviseRun>(superviseRequest(n, policy)))),
  ),
};
const actorsRun = await engine<ActorsRun>(actorsRequest());
// Every run the GenServer figure's controls can ask for, so its status line keeps room for the longest.
const actorsRoom = await Promise.all(ACTOR_CLIENTS.flatMap((n) => ACTOR_CRASHES.map(([crash]) => engine<ActorsRun>(actorsRequest(crash, n)))));
const hedge = await engine<HedgeRun>(hedgeRequest());
const breaker = { off: await engine<BreakerRun>(breakerRequest(false)), on: await engine<BreakerRun>(breakerRequest(true)) };
// The RaptorQ figure sends a picture: its bytes are the payload, the same file the page fetches.
const picture = readFileSync(join(root, "static/fountain.rgb"));
if (picture.length !== FOUNTAIN.width * FOUNTAIN.height * 3) throw Error(`static/fountain.rgb is ${picture.length} bytes, not ${FOUNTAIN.width} × ${FOUNTAIN.height} × 3`);
const lossDrop = Math.round(((picture.length / FOUNTAIN.symbol + FOUNTAIN.repair) * FOUNTAIN.loss) / 100);
const raptorq = await engine<RaptorqRun>(raptorqRequest(lossDrop, FOUNTAIN.repair, FOUNTAIN.seed, picture.toString("base64"), FOUNTAIN.symbol));
const twoCities = wordsOf(TWO_CITIES);
const words = await engine<WordsRun>(wordsRequest(twoCities));
// The slider's ends and a middle, so the words figure's status line keeps room for what they say.
const wordsRoom = await Promise.all([WORDS.min, 12, WORDS.max].map((tick) => engine<WordsRun>(wordsRequest(twoCities, tick))));
const sweepAll = async (variant: SweepVariant) => {
  const chunks: SweepRun[] = [];
  for (let from = SWEEP.from; from < SWEEP.from + SWEEP.seeds; from += SWEEP.chunk) chunks.push(await engine<SweepRun>(sweepRequest(variant, from)));
  return chunks;
};
const sweep = { correct: await sweepAll("correct"), buggy: await sweepAll("buggy") };
console.log(`Engine ran ${requests} requests in ${(performance.now() - t0).toFixed(0)} ms.`);

// The page's claims about the recorded runs, checked: a figure that says "all oracles passed" or "the lab
// caught it" stops the build if the run says otherwise.
if (!storm.report.oracles_passed) throw Error(`storm: an oracle failed: ${storm.report.oracles.filter((o) => !o.passed).map((o) => o.name).join(", ")}`);
if (storm.totals.leaked !== 0 || storm.obligations.some((o) => o.state === "leaked")) throw Error("storm: an obligation leaked");
if (storm.server.cancel_requested === null || !storm.requests.some((q) => q.accepted && q.cancel_requested !== null))
  throw Error("storm: the recorded cancel found no request in flight; the hero would show nothing draining");
if (!hero.report.oracles_passed) throw Error(`hero: an oracle failed: ${hero.report.oracles.filter((o) => !o.passed).map((o) => o.name).join(", ")}`);
if (!hero.obligations.every((o) => o.state !== "leaked")) throw Error("hero: an obligation leaked");
if (!leak.correct.report.oracles_passed) throw Error("leak: the correct variant failed an oracle");
if (leak.leaky.report.oracles.find((o) => o.name === "obligation_leak")?.passed !== false) throw Error("leak: the leaky variant wasn't caught by obligation_leak");
if (!explore.bug.failing || explore.fixed.failing) throw Error(`explore: expected the bug to fail and the fix to pass (${explore.bug.failing}, ${explore.fixed.failing})`);
if (explore.fixed.search !== "SearchExhausted") throw Error(`explore: the fix's search ended ${explore.fixed.search}, not SearchExhausted`);
if (!raptorq.recovered || raptorq.decoded !== picture.toString("base64")) throw Error("raptorq: the recorded decode failed, or returned other bytes than the picture's");
// The page draws the rebuilt picture from the file itself, on the strength of this check; it needn't carry the bytes twice.
delete raptorq.decoded;
for (const r of [actorsRun, ...actorsRoom]) {
  if (!r.report.oracles_passed || r.totals.leaked !== 0) throw Error("actors: an oracle failed or a reply obligation leaked");
}
if (actorsRun.totals.restarts !== 1 || actorsRun.totals.downs !== 1) throw Error(`actors: the recorded run should crash once (${actorsRun.totals.restarts} restarts, ${actorsRun.totals.downs} DOWN)`);
if (hedge.hedged.p99 >= hedge.baseline.p99) throw Error(`hedge: hedging didn't cut p99 (${hedge.baseline.p99} → ${hedge.hedged.p99})`);
if (!hedge.report.oracles_passed || !hedge.baseline.oracles_passed || hedge.hedged.obligations.leaked + hedge.baseline.obligations.leaked !== 0)
  throw Error("hedge: an oracle failed or a lease leaked");
for (const r of [breaker.off, breaker.on]) if (!r.report.oracles_passed || r.obligations.leaked !== 0) throw Error("breaker: an oracle failed or a connection lease leaked");
if (!breaker.on.states.some((s) => s.state === "open") || breaker.on.states.at(-1)?.state !== "closed") throw Error("breaker: the breaker didn't open during the outage and close after it");
if (breaker.on.totals.time_waiting_on_failures_ns >= breaker.off.totals.time_waiting_on_failures_ns) throw Error("breaker: the breaker didn't cut the time spent waiting on failures");
for (const r of [words, ...wordsRoom]) {
  if (r.reserved.arrived.length !== r.count || r.reserved.lost.length !== 0 || !r.reserved.in_order) throw Error("words: reserve-then-send didn't deliver every word in order");
  if (r.dropped.arrived.length + r.dropped.lost.length !== r.count) throw Error("words: the dropped writer's words don't add up");
  if (!r.dropped.oracles_passed || !r.reserved.oracles_passed) throw Error("words: an oracle failed");
}
if (words.dropped.lost.length === 0) throw Error("words: the recorded run lost no words; the figure would show no difference");
{
  const correct = sweep.correct.flatMap((c) => c.runs);
  const buggy = sweep.buggy.flatMap((c) => c.runs);
  if (correct.length !== SWEEP.seeds || buggy.length !== SWEEP.seeds) throw Error("sweep: a chunk came back short");
  if (!correct.every((r) => r.passed && r.leaked === 0)) throw Error(`sweep: the correct code failed seed ${correct.find((r) => !r.passed)?.seed}`);
  const failing = buggy.filter((r) => !r.passed);
  if (failing.length === 0 || failing.length > SWEEP.seeds / 4) throw Error(`sweep: the planted bug failed ${failing.length} of ${SWEEP.seeds} seeds; the figure is tuned for a rare bug`);
  if (!failing.every((r) => r.failed.includes("obligation_leak") && r.leaked > 0)) throw Error("sweep: a failing seed wasn't named by obligation_leak");
}

/* ---------- Scripts ---------- */
const bundle = await Bun.build({
  entrypoints: [join(root, "src/client/home.ts"), join(root, "src/client/worker.ts")],
  target: "browser",
  format: "esm",
  splitting: true,
  minify: process.env.AS_PROFILE !== "1",
  naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" },
});
if (!bundle.success) throw new AggregateError(bundle.logs, "The client did not bundle");
const entries: Record<string, string> = {};
for (const file of bundle.outputs) {
  const path = `/assets/${file.path.replace(/^\.?\//, "")}`;
  if (file.kind === "entry-point") entries[path.includes("/worker-") ? "worker" : "home"] = path;
  emit(path, new Uint8Array(await file.arrayBuffer()));
}
const config = {
  wasm: hashed("asup-web", "wasm", wasm),
  worker: entries.worker,
  hero: hashed("storm", "json", JSON.stringify(storm)),
};

/* ---------- Files, before the pages that point at them ---------- */
cpSync(join(root, "static"), out, { recursive: true });
if (existsSync(join(root, "media"))) cpSync(join(root, "media"), join(out, "media"), { recursive: true });
for (const [font, pkg, file] of [
  ["inter-latin", "inter", "inter-latin-opsz-normal"],
  ["inter-greek", "inter", "inter-greek-opsz-normal"],
  ["mono-latin", "jetbrains-mono", "jetbrains-mono-latin-wght-normal"],
  ["mono-greek", "jetbrains-mono", "jetbrains-mono-greek-wght-normal"],
] as const) {
  const dir = join(root, "node_modules/@fontsource-variable", pkg);
  renamed.set(`/fonts/${font}.woff2`, hashed(font, "woff2", readFileSync(join(dir, "files", `${file}.woff2`))));
  emit(`fonts/${pkg}-license.txt`, readFileSync(join(dir, "LICENSE")));
}
let css = readFileSync(join(out, "site.css"), "utf8");
for (const [from, to] of renamed) {
  if (!css.includes(`url(${from})`)) throw Error(`site.css no longer loads ${from}; update the font list in build.ts`);
  css = css.replaceAll(`url(${from})`, `url(${to})`);
}
emit("site.css", css);
const PATHS = ["/", "/start/", "/atp/"];
emit("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${PATHS.map((p) => `<url><loc>${origin}${p}</loc></url>`).join("")}</urlset>`);
emit("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
emit("_headers", "# Caching is set in worker.js.\n");

/* ---------- Pages ---------- */
const SHARE_ALT = {
  home: "Asupersync: async Rust that finishes what it starts. A server's region full of request regions, cancelled mid-flight: each one draining, finalizing and closing, with nothing leaked.",
  start: "Asupersync, Get started: from cargo add to quiescence. Cargo.toml, the second step of the on-ramp (a JoinSet that joins everything it spawned), and the on-ramp's four steps.",
  atp: "ATP on asupersync: lose packets, keep every byte. A picture sent through RaptorQ: as it arrived, with the bands its lost symbols carried missing, and as the decoder rebuilt it, byte for byte.",
};
const share = (name: keyof typeof SHARE_ALT): Shell["share"] => {
  const at = (kind: "og" | "x") => {
    const path = `/media/share/${name}-${kind}.jpg`;
    const disk = join(root, path);
    return existsSync(disk) ? `${path}?v=${hash(readFileSync(disk))}` : path;
  };
  return { og: at("og"), x: at("x"), alt: SHARE_ALT[name] };
};
const page = (o: Omit<Shell, "version">) => emit(`${o.path}index.html`, shell({ ...o, version: asset }));
// The class is set before the first paint, so content waits for its entrance only where scripts run.
const js = `<script>document.documentElement.classList.add("js")</script>`;
const homeHead = `${js}<link rel="stylesheet" href="${asset("/home.css")}"><link rel="modulepreload" href="${entries.home}"><script type="application/json" id="as-config">${JSON.stringify(config)}</script><script type="module" src="${entries.home}" onerror="document.documentElement.classList.remove('js')"></script>`;
page({
  path: "/",
  share: share("home"),
  title: "Asupersync · Async Rust that finishes what it starts",
  body: home({
    engineBytes: wasm.length,
    engineRelease,
    hero: storm,
    regions: { budget },
    cancel: { run: hero, race, hedge },
    obligations: { leak, words, wordsRoom },
    lab: { explore, seeds, sweep },
    actors: { actors: actorsRun, actorsRoom, supervise },
    stack: { breaker, raptorq, payloadUrl: asset("/fountain.rgb"), engineRelease },
  }),
  nav: homeNav,
  head: homeHead,
});
page({
  path: "/start/",
  share: share("start"),
  title: "Get started",
  description: "Install asupersync, write a first program and climb the on-ramp: four complete programs from #[main] to a lab test that catches a leaked permit, plus the map from tokio.",
  body: guide,
  head: js,
  solid: true,
});
page({
  path: "/atp/",
  share: share("atp"),
  title: "ATP: file transfer over RaptorQ",
  description: "ATP moves files over TCP, QUIC or RaptorQ-over-UDP with verified commits and transfers that resume after a crash. Lose packets and watch a fountain code rebuild a picture in your browser, then see where ATP beats rsync.",
  body: atp({ raptorq, payloadUrl: asset("/fountain.rgb"), engineBytes: wasm.length, engineRelease }),
  head: homeHead,
  solid: true,
});
emit("404.html", shell({ path: "/404/", share: share("home"), title: "Page not found", body: missing, head: js, solid: true, missing: true, version: asset }));

console.log(
  `Built from asupersync ${facts.release.tag} and ${facts.head}: ${facts.fmt(facts.tests)} tests, ${facts.oracles.all.length} oracles, engine ${(wasm.length / 1e6).toFixed(1)} MB, hero trace ${storm.report.event_hash}.`,
);
