/**
 * Runs the built engine under Bun through the site's WASI shim (src/wasi.ts), times each request, and
 * records each op's default response in engine/out-examples/<name>.json (compact JSON, as the engine
 * writes it), so figures can be designed against real data.
 *
 *   bun engine/run.ts                 every default request, 5 runs each
 *   bun engine/run.ts '<json>' ...    just these requests, timed but not recorded
 *   REPEAT=10 bun engine/run.ts       more runs per request
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWasi } from "../src/wasi";

const here = import.meta.dir;
const wasm = join(here, "dist", "asup-web.wasm");
const outDir = join(here, "out-examples");
const REPEAT = Number(process.env.REPEAT ?? 5);

/** Each op's default request: what the page opens on. */
export const defaults: Record<string, Record<string, unknown>> = {
  ping: { op: "ping" },
  hero: { op: "hero" },
  "hero-server": { op: "hero", cancel: "server" },
  "hero-none": { op: "hero", cancel: "none" },
  race: { op: "race" },
  explore: { op: "explore" },
  "explore-fixed": { op: "explore", fixed: true },
  seeds: { op: "seeds" },
  leak: { op: "leak" },
  "leak-correct": { op: "leak", variant: "correct" },
  budget: { op: "budget" },
  "budget-inner": { op: "budget", outer_ms: 300, inner_ms: 80 },
  "budget-polls": { op: "budget", outer_ms: 1000, inner_ms: 1000, poll_quota: 5 },
  supervise: { op: "supervise" },
  "supervise-all": { op: "supervise", policy: "one_for_all" },
  "supervise-limit": { op: "supervise", failures: 5 },
  raptorq: { op: "raptorq" },
  "raptorq-short": { op: "raptorq", repair: 4 },
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const requests: [string, Record<string, unknown>][] = args.length
    ? args.map((a, i) => {
        const r = JSON.parse(a);
        return [`${r.op}-${i}`, r];
      })
    : Object.entries(defaults);
  const bytes = await Bun.file(wasm).arrayBuffer();
  let t = performance.now();
  const module = await WebAssembly.compile(bytes);
  console.log(`compile ${(performance.now() - t).toFixed(1)} ms, ${bytes.byteLength} bytes`);
  mkdirSync(outDir, { recursive: true });
  for (const [name, request] of requests) {
    const text = JSON.stringify(request);
    const total: number[] = [];
    const engine: number[] = [];
    let first = "";
    for (let r = 0; r < REPEAT; r++) {
      t = performance.now();
      const out = await runWasi(module, text);
      total.push(performance.now() - t);
      engine.push(Number(JSON.parse(out).engine_ms));
      if (r === 0) first = out;
    }
    if (!args.length) writeFileSync(join(outDir, `${name}.json`), first);
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const error = JSON.parse(first).error;
    console.log(
      `${name.padEnd(16)} ${text.padEnd(64)} median ${median(total).toFixed(1)} ms (engine ${median(engine).toFixed(1)} ms), ` +
        `${first.length} B${error ? `  ERROR ${error}` : ""}`,
    );
  }
}
