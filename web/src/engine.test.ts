/**
 * `bun run test`: the engine's contracts, checked against the built engine through the site's own WASI
 * shim. Needs engine/dist/asup-web.wasm (`bun run engine`).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runWasi } from "./wasi";

const module = new WebAssembly.Module(readFileSync(join(import.meta.dir, "../engine/dist/asup-web.wasm")));
const engine = async (request: object) => JSON.parse(await runWasi(module, JSON.stringify(request)));

/** Each op's default request: what the page opens on. */
const DEFAULTS: Record<string, object> = {
  ping: { op: "ping" },
  hero: { op: "hero" },
  race: { op: "race" },
  explore: { op: "explore" },
  seeds: { op: "seeds" },
  leak: { op: "leak" },
  budget: { op: "budget" },
  supervise: { op: "supervise" },
  raptorq: { op: "raptorq" },
};

/** The response without wall-clock fields (`*_ms`), which are the only ones allowed to vary. */
function withoutTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTimes);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !key.endsWith("_ms"))
        .map(([key, v]) => [key, withoutTimes(v)]),
    );
  }
  return value;
}

type Oracle = { name: string; passed: boolean; violation?: string };

describe("every op's default request", () => {
  for (const [name, request] of Object.entries(DEFAULTS)) {
    test(`${name} succeeds and gives the same response twice`, async () => {
      const first = await engine(request);
      expect(first.error).toBeUndefined();
      const second = await engine(request);
      expect(withoutTimes(second)).toEqual(withoutTimes(first));
    });
  }
});

describe("hero", () => {
  test("cancelling request-2 mid-flight passes every oracle and aborts both of its obligations", async () => {
    const run = await engine({ op: "hero" });
    const oracles: Oracle[] = run.report.oracles;
    expect(oracles.length).toBeGreaterThan(0);
    expect(oracles.filter((o) => !o.passed)).toEqual([]);
    expect(run.report.quiescent).toBe(true);
    expect(run.report.lab_test_passed).toBe(true);
    const request2 = run.regions.find((r: { name: string }) => r.name === "request-2");
    expect(request2.cancel_requested).toBe(120_000_000);
    expect(request2.closed).toBeGreaterThan(request2.close_begin);
    const aborted = run.obligations.filter((o: { state: string }) => o.state === "aborted");
    expect(aborted.map((o: { reason: string }) => o.reason)).toEqual(["cancel", "cancel"]);
  });

  test("with no cancel, everything commits, completes and closes", async () => {
    const run = await engine({ op: "hero", cancel: "none" });
    expect(run.report.lab_test_passed).toBe(true);
    expect(run.obligations.every((o: { state: string }) => o.state === "committed")).toBe(true);
    expect(run.tasks.every((t: { outcome: string }) => t.outcome === "ok")).toBe(true);
    expect(run.regions.every((r: { cancel_requested: number | null }) => r.cancel_requested === null)).toBe(true);
  });
});

describe("leak", () => {
  test("the leaky variant fails obligation_leak, and the correct one passes it", async () => {
    const leaky = await engine({ op: "leak", variant: "leaky" });
    const leak = (leaky.report.oracles as Oracle[]).find((o) => o.name === "obligation_leak");
    expect(leak?.passed).toBe(false);
    expect(leak?.violation).toContain("leaked=1");
    const correct = await engine({ op: "leak", variant: "correct" });
    expect((correct.report.oracles as Oracle[]).every((o) => o.passed)).toBe(true);
  });
});

describe("explore", () => {
  test("three workers: all 90 schedules explored, 84 lose an update, and the first failure replays", async () => {
    const run = await engine({ op: "explore" });
    expect(run.search).toBe("SearchExhausted");
    expect(run.outcomes).toHaveLength(90);
    expect(run.failing).toBe(84);
    expect([...run.outcomes].filter((c) => c === "F")).toHaveLength(84);
    expect(run.replay.reproduced).toBe(true);
    for (const s of run.schedules) expect(run.outcomes[s.index]).toBe(s.ok ? "P" : "F");
  });

  test("with the mutex, every schedule passes", async () => {
    const run = await engine({ op: "explore", fixed: true });
    expect(run.search).toBe("SearchExhausted");
    expect(run.failing).toBe(0);
  });
});
