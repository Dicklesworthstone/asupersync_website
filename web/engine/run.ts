/**
 * Runs the built engine under Bun through the site's WASI shim (src/wasi.ts), times each request, checks
 * that its repeats agree (apart from the wall-clock fields), and records each listed request's response in
 * engine/out-examples/<name>.json (compact JSON, as the engine writes it), so figures can be designed
 * against real data.
 *
 *   bun engine/run.ts                 every request below, 5 runs each
 *   bun engine/run.ts '<json>' ...    just these requests, timed and checked but not recorded
 *   REPEAT=10 bun engine/run.ts       more runs per request
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACTORS,
  HEDGE,
  STORM,
  TWO_CITIES,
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
} from "../src/scenes";
import { runWasi } from "../src/wasi";

const here = import.meta.dir;
const wasm = join(here, "dist", "asup-web.wasm");
const outDir = join(here, "out-examples");
const REPEAT = Number(process.env.REPEAT ?? 5);
if (!Number.isInteger(REPEAT) || REPEAT < 1) throw Error(`REPEAT must be a whole number of runs, at least 1, not ${process.env.REPEAT}`);

/** What the page opens on (the scenes' default requests), and the other states its controls reach. */
export const defaults: Record<string, { op: string; [k: string]: unknown }> = {
  ping: { op: "ping" },
  hero: heroRequest(),
  "hero-request-2": heroRequest("request-2"),
  "hero-none": heroRequest("none"),
  race: raceRequest(),
  explore: exploreRequest(false),
  "explore-fixed": exploreRequest(true),
  seeds: seedsRequest(),
  leak: leakRequest("leaky"),
  "leak-correct": leakRequest("correct"),
  budget: budgetRequest(),
  "budget-inner": budgetRequest(300, 80),
  "budget-polls": budgetRequest(1000, 1000, 5),
  supervise: superviseRequest(),
  "supervise-all": superviseRequest(undefined, "one_for_all"),
  "supervise-limit": superviseRequest(5),
  raptorq: raptorqRequest(),
  "raptorq-short": raptorqRequest(undefined, 4),
  words: wordsRequest(wordsOf(TWO_CITIES)),
  sweep: sweepRequest("buggy"),
  storm: stormRequest(),
  "storm-none": stormRequest(STORM.requests, "none"),
  "storm-256": stormRequest(256),
  hedge: hedgeRequest(),
  "hedge-slow": hedgeRequest(HEDGE.hedge_ms, 15),
  breaker: breakerRequest(true),
  "breaker-off": breakerRequest(false),
  actors: actorsRequest(),
  "actors-none": actorsRequest(0),
  "actors-6x12": actorsRequest(ACTORS.crash_at, 6, 12),
};

/** The engine's only wall-clock fields; every other field must repeat exactly. */
const WALL_CLOCK = new Set(["engine_ms", "explore_ms", "replay_ms", "sweep_ms", "encode_ms", "decode_ms"]);
const withoutWallClock = (text: string) => JSON.stringify(JSON.parse(text), (key, value) => (WALL_CLOCK.has(key) ? undefined : value));

if (import.meta.main) {
  const args = process.argv.slice(2);
  const requests: [string, unknown][] = args.length
    ? args.map((a, i) => {
        const r = JSON.parse(a);
        return [`${r?.op}-${i}`, r];
      })
    : Object.entries(defaults);
  const bytes = await Bun.file(wasm).arrayBuffer();
  let t = performance.now();
  const module = await WebAssembly.compile(bytes);
  console.log(`compile ${(performance.now() - t).toFixed(1)} ms, ${bytes.byteLength} bytes`);
  mkdirSync(outDir, { recursive: true });
  let unstable = 0;
  for (const [name, request] of requests) {
    const text = JSON.stringify(request);
    const total: number[] = [];
    const engine: number[] = [];
    let first = "";
    let same = true;
    for (let r = 0; r < REPEAT; r++) {
      t = performance.now();
      const out = await runWasi(module, text);
      total.push(performance.now() - t);
      engine.push(Number(JSON.parse(out).engine_ms ?? 0));
      if (r === 0) first = out;
      else same &&= withoutWallClock(out) === withoutWallClock(first);
    }
    if (!same) unstable++;
    if (!args.length) writeFileSync(join(outDir, `${name}.json`), first);
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const error = JSON.parse(first).error;
    console.log(
      `${name.padEnd(16)} ${text.padEnd(64)} median ${median(total).toFixed(1)} ms (engine ${median(engine).toFixed(1)} ms), ` +
        `${first.length} B${error ? `  ERROR ${error}` : ""}${same ? "" : "  NOT DETERMINISTIC"}`,
    );
  }
  if (unstable) {
    console.error(`${unstable} request(s) gave different responses on different runs`);
    process.exitCode = 1;
  }
}
