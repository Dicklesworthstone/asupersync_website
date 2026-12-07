/**
 * `bun run test`: the engine's contracts, checked against the built engine through the site's own WASI
 * shim. Needs engine/dist/asup-web.wasm (`bun run engine`). The requests are the ones the page sends
 * (src/scenes.ts), at its defaults and across its controls.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { snippet } from "./engine-code";
import {
  HERO,
  budgetRequest,
  exploreRequest,
  heroRequest,
  leakRequest,
  raceRequest,
  raptorqRequest,
  seedsRequest,
  superviseRequest,
  type CancelTarget,
  type HeroRun,
  type Oracle,
  type Policy,
} from "./scenes";
import { runWasi } from "./wasi";

const module = new WebAssembly.Module(readFileSync(join(import.meta.dir, "../engine/dist/asup-web.wasm")));
/** One run of the engine on `request` (a string is sent as it is), parsed. */
const engine = async (request: unknown): Promise<any> =>
  JSON.parse(await runWasi(module, typeof request === "string" ? request : JSON.stringify(request)));
/** A run that must succeed. */
async function ok(request: object): Promise<any> {
  const run = await engine(request);
  expect(run.error).toBeUndefined();
  return run;
}

const MS = 1e6;
/** The engine's only wall-clock fields: everything else must repeat exactly. */
const WALL_CLOCK = new Set(["engine_ms", "explore_ms", "replay_ms", "sweep_ms", "encode_ms", "decode_ms"]);
const withoutWallClock = (run: unknown) => JSON.parse(JSON.stringify(run, (key, value) => (WALL_CLOCK.has(key) ? undefined : value)));

/** Fields that hold a virtual time or a duration, in nanoseconds. */
const TIME_KEY = /^(t|opened|cancel_requested|close_begin|closed|spawned|completed|reserved|resolved|start|end|drained_at|deadline)$|_ns$/;
/** Every time in a response, with where it was found. (Budget's `completed` is a flag, the hero's a time.) */
function times(value: unknown, path = ""): [string, number][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => times(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, v]) => [
    ...(TIME_KEY.test(key) && typeof v === "number" ? [[`${path}.${key}`, v] as [string, number]] : []),
    ...times(v, `${path}.${key}`),
  ]);
}

/** What the page opens on, and the other states its controls reach. */
const PAGE: Record<string, object> = {
  ping: { op: "ping" },
  hero: heroRequest(),
  "hero, request-2": heroRequest("request-2"),
  "hero, nothing": heroRequest("none"),
  "hero, at the slider's start": heroRequest("server", HERO.min),
  "hero, at the slider's end": heroRequest("server", HERO.max),
  race: raceRequest(),
  "race, a tie": raceRequest([20, 20, 200]),
  explore: exploreRequest(false),
  "explore, fixed": exploreRequest(true),
  seeds: seedsRequest(),
  "seeds, the next eight": seedsRequest(9),
  leak: leakRequest("leaky"),
  "leak, correct": leakRequest("correct"),
  budget: budgetRequest(),
  "budget, inner tighter": budgetRequest(300, 80),
  supervise: superviseRequest(),
  "supervise, one for all, 5 failures": superviseRequest(5, "one_for_all"),
  raptorq: raptorqRequest(),
  "raptorq, too few": raptorqRequest(16, 0),
};

describe("every request the page makes", () => {
  for (const [name, request] of Object.entries(PAGE)) {
    test(`${name}: succeeds, and repeats exactly apart from the wall-clock fields`, async () => {
      const first = await ok(request);
      const second = await ok(request);
      expect(withoutWallClock(second)).toEqual(withoutWallClock(first));
    });
    test(`${name}: every time is whole virtual nanoseconds since the run started`, async () => {
      // Virtual time starts at 1 s inside the engine; a time that wasn't made relative shows up as ≥ 1 s.
      for (const [where, t] of times(await ok(request))) {
        expect({ where, t, whole: Number.isSafeInteger(t), relative: t >= 0 && t < 1e9 }).toEqual({ where, t, whole: true, relative: true });
      }
    });
  }
});

/* ---------- hero ---------- */

const OUTCOMES = ["ok", "err", "cancelled", "panicked"];

/** The protocol's order, for one run: what every hero run must satisfy, whatever was cancelled when. */
function checkHero(run: HeroRun, target: CancelTarget, at: number) {
  expect(run.report.oracles.filter((o) => !o.passed)).toEqual([]);
  expect(run.report.quiescent).toBe(true);
  const region = (id: string) => run.regions.find((r) => r.id === id)!;
  const inside = (inner: string, outer: string): boolean => inner === outer || (region(inner)?.parent ? inside(region(inner).parent!, outer) : false);
  for (const r of run.regions.filter((r) => r.name !== "root")) {
    expect(r.closed).not.toBeNull();
    expect(r.close_begin!).toBeLessThanOrEqual(r.closed!);
    // A cancel is the visitor's, or its parent's: never the region's own close.
    if (r.cancel_requested !== null) expect(r.cancel_requested).toBe(at * MS);
  }
  if (target === "none") expect(run.regions.every((r) => r.cancel_requested === null)).toBe(true);
  for (const k of run.tasks) {
    expect(k.name).toBeString();
    expect(OUTCOMES).toContain(k.outcome);
    if (region(k.region).name === "root") continue;
    expect(k.completed).toBeLessThanOrEqual(region(k.region).closed!);
    if (k.cancel_requested !== null) {
      expect(k.cancel_requested).toBe(at * MS);
      expect(k.outcome).toBe("cancelled");
    } else expect(k.outcome).toBe("ok");
  }
  for (const o of run.obligations) {
    const holder = run.tasks.find((k) => k.id === o.task)!;
    expect(o.state).toBe(holder.cancel_requested === null ? "committed" : "aborted");
    if (o.state === "aborted") expect(o.reason).toBe("cancel");
    expect(o.resolved).toBeLessThanOrEqual(holder.completed);
  }
  // One finalizer per request and server region, run after every task under it finished, and before it closed.
  expect(run.finalizers).toHaveLength(3);
  for (const f of run.finalizers) {
    for (const k of run.tasks.filter((k) => inside(k.region, f.region))) expect(k.completed).toBeLessThanOrEqual(f.start);
    expect(f.end).toBeGreaterThan(f.start);
    expect(f.end).toBeLessThanOrEqual(region(f.region).closed!);
  }
}

describe("hero", () => {
  test("the page's run: the server, cancelled at 120 ms, drains, aborts what was held, finalizes and closes", async () => {
    const run: HeroRun = await ok(heroRequest());
    checkHero(run, "server", 120);
    const named = (name: string) => run.regions.find((r) => r.name === name)!;
    expect(named("server").cancel_requested).toBe(120 * MS);
    expect(named("request-2").cancel_requested).toBe(120 * MS);
    // request-1 had already closed on its own.
    expect(named("request-1").cancel_requested).toBeNull();
    expect(named("request-1").closed!).toBeLessThan(120 * MS);
    expect(run.obligations.filter((o) => o.state === "aborted")).toHaveLength(2);
  });

  test("across the page's controls, every run keeps the protocol's order and passes every oracle", async () => {
    for (const target of ["request-2", "server", "none"] as CancelTarget[]) {
      for (let at = HERO.min; at <= HERO.max; at += 50) checkHero(await ok(heroRequest(target, at)), target, at);
    }
  });

  test("a cancel at 0 or 10 ms lands after every task started, with every finalizer in place", async () => {
    for (const at of [0, 10]) {
      const run: HeroRun = await ok(heroRequest("server", at));
      checkHero(run, "server", at);
      expect(run.regions.find((r) => r.name === "server")!.cancel_requested).toBe(at * MS);
      expect(run.obligations).toHaveLength(4);
      expect(run.obligations.every((o) => o.state === "aborted")).toBe(true);
    }
  });

  test("cancel_ms outside 0 to 2000 is clamped, and the response says which time ran", async () => {
    for (const [asked, ran] of [[-5, 0], [1e9, 2000]]) {
      const run = await ok({ ...heroRequest("server"), cancel_ms: asked });
      expect(run.cancel_ms).toBe(ran);
      expect(withoutWallClock(run)).toEqual(withoutWallClock(await ok(heroRequest("server", ran))));
    }
  });

  test("a cancel that falls due after everything closed changes nothing, and holds nothing open", async () => {
    const none = await ok(heroRequest("none"));
    for (const target of ["server", "request-2"] as CancelTarget[]) {
      const late = await ok(heroRequest(target, 1000));
      expect(late.regions).toEqual(none.regions);
      expect(late.tasks).toEqual(none.tasks);
      expect(late.report.now_ns).toBe(none.report.now_ns);
    }
  });
});

/* ---------- race ---------- */

describe("race", () => {
  test("the fastest replica wins; the others are cancelled with RaceLost, and drained with their children before it returns", async () => {
    const run = await ok(raceRequest());
    expect(run.report.oracles.filter((o: Oracle) => !o.passed)).toEqual([]);
    expect(run.winner).toBe("replica-b");
    expect(run.winner_done_ns).toBe(40 * MS);
    for (const b of run.branches) {
      expect(b.drained_at).toBeLessThanOrEqual(run.returned_ns);
      if (b.name === run.winner) {
        expect(b.cancel_requested).toBeNull();
        expect(b.child.obligation_state).toBe("committed");
      } else {
        expect(b.cancel_kind).toBe("RaceLost");
        expect(b.cancel_requested).toBe(run.winner_done_ns);
        expect(b.child.obligation_state).toBe("aborted");
      }
    }
  });
});

/* ---------- explore ---------- */

describe("explore", () => {
  test("three workers: all 90 schedules, 84 lose an update, and each shown schedule's counter matches its own steps", async () => {
    const run = await ok(exploreRequest(false));
    expect(run.search).toBe("SearchExhausted");
    expect(run.schedules_explored).toBe(90);
    expect(run.completed).toBe(90);
    expect(run.outcomes).toHaveLength(90);
    expect(run.failing).toBe(84);
    expect([...run.outcomes].filter((c) => c === "F")).toHaveLength(84);
    expect(run.schedules.filter((s: any) => !s.ok)).toHaveLength(12);
    for (const s of run.schedules) {
      // The counter the run left is the last value any task wrote, and a schedule passes exactly when it is 3.
      const writes = s.actions.filter((a: any) => a.act === "write");
      expect(writes).toHaveLength(3);
      expect(s.final).toBe(writes.at(-1).value);
      expect(s.ok).toBe(s.final === run.expected);
      expect(s.dispatches).toHaveLength(s.enabled_sizes.length);
    }
  });

  test("the first failure replays from its receipt: same steps, same counter, same trace", async () => {
    const run = await ok(exploreRequest(false));
    const source = run.schedules.find((s: any) => s.index === run.replay.index);
    expect(source.ok).toBe(false);
    expect(run.replay).toMatchObject({ reproduced: true, same_fingerprint: true, failure: null, final: source.final });
    expect(run.replay.receipt_bytes).toBeGreaterThan(0);
    expect(run.replay.actions).toEqual(source.actions);
  });

  test("with the mutex, every schedule passes, and there is nothing to replay", async () => {
    const run = await ok(exploreRequest(true));
    expect(run.search).toBe("SearchExhausted");
    expect(run.failing).toBe(0);
    expect(run.replay).toBeNull();
    expect(run.seed_sweep.failing_seeds).toEqual([]);
  });
});

/* ---------- seeds ---------- */

describe("seeds", () => {
  test("different seeds, different orders; the same seed, or its receipt, the same one", async () => {
    const run = await ok(seedsRequest());
    expect(run.runs.map((r: any) => r.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const r of run.runs) {
      // Nine pushes, each producer's own in order.
      expect([...r.order].sort()).toEqual(["A0", "A1", "A2", "B0", "B1", "B2", "C0", "C1", "C2"]);
      for (const p of "ABC") expect(r.order.filter((x: string) => x[0] === p)).toEqual([`${p}0`, `${p}1`, `${p}2`]);
    }
    expect(run.distinct_orders).toBeGreaterThan(1);
    expect(Object.values(run.replay_same_seed).filter((v) => typeof v === "boolean")).toEqual([true, true, true, true, true]);
    expect(run.replay_from_receipt).toMatchObject({ quiescent: true, same_order: true, same_schedule_hash: true });
  });
});

/* ---------- leak ---------- */

describe("leak", () => {
  test("the leaky variant leaks its lease and fails obligation_leak; the correct one aborts it and passes", async () => {
    const leaky = await ok(leakRequest("leaky"));
    const leak = (leaky.report.oracles as Oracle[]).find((o) => o.name === "obligation_leak");
    expect(leak?.passed).toBe(false);
    expect(leak?.violation).toContain("leaked=1");
    expect(leaky.obligations.map((o: any) => o.state)).toEqual(["leaked"]);
    const correct = await ok(leakRequest("correct"));
    expect((correct.report.oracles as Oracle[]).every((o) => o.passed)).toBe(true);
    expect(correct.obligations.map((o: any) => [o.state, o.reason])).toEqual([["aborted", "cancel"]]);
  });
});

/* ---------- budget ---------- */

describe("budget", () => {
  test("the tighter deadline wins, whichever region sets it, and fires on time", async () => {
    for (const [outer, inner] of [[100, 300], [300, 80]] as const) {
      const w = (await ok(budgetRequest(outer, inner))).body.worker;
      const tighter = Math.min(outer, inner) * MS;
      expect(w).toMatchObject({ cancel_kind: "Deadline", completed: false, effective_deadline_ns: tighter, ended_ns: tighter });
      // Polled when it started, and again when the deadline woke it.
      expect(w.polls).toBeGreaterThanOrEqual(2);
    }
  });

  test("work that fits finishes; a poll quota cancels after exactly that many polls, before any time passes", async () => {
    expect((await ok(budgetRequest(500, 500, 0, 100))).body.worker).toMatchObject({ completed: true, cancel_kind: null, ended_ns: 100 * MS });
    // The page's 500 ms of work, under deadlines at the top of its dials.
    expect((await ok(budgetRequest(600, 600))).body.worker).toMatchObject({ completed: true, cancel_kind: null, ended_ns: 500 * MS });
    expect((await ok(budgetRequest(1000, 1000, 5))).body.worker).toMatchObject({ completed: false, cancel_kind: "PollQuota", polls: 5, ended_ns: 0 });
  });
});

/* ---------- supervise ---------- */

describe("supervise", () => {
  for (const policy of ["one_for_one", "one_for_all"] as Policy[]) {
    for (const failures of [1, 2, 5]) {
      test(`${policy}, ${failures} failures: every generation the supervisor started, restarts up to the limit`, async () => {
        const run = await ok(superviseRequest(failures, policy));
        const { generations, started } = run.body;
        expect(generations).toHaveLength(started);
        expect(run.report.oracles.filter((o: Oracle) => !o.passed)).toEqual([]);
        const of = (name: string) => generations.filter((g: any) => g.name === name);
        const flaky = of("flaky");
        // Each failure costs a restart, up to max_restarts (3); the generations are numbered 1, 2, 3...
        expect(flaky.map((g: any) => g.generation)).toEqual(Array.from({ length: Math.min(failures, 3) + 1 }, (_, i) => i + 1));
        expect(flaky.filter((g: any) => g.outcome === "err")).toHaveLength(Math.min(failures, 4));
        const steady = of("steady");
        if (policy === "one_for_one") expect(steady.map((g: any) => g.outcome)).toEqual(["ok"]);
        else {
          // One for all: steady is cancelled each time flaky fails, at that moment, and restarted with it.
          expect(steady).toHaveLength(flaky.length);
          flaky.forEach((g: any, i: number) => {
            if (g.outcome === "err" && i < flaky.length - 1) expect(steady[i]).toMatchObject({ outcome: "cancelled", end: g.end });
          });
        }
        for (const g of generations) expect(g.end).toBeGreaterThanOrEqual(g.start);
      });
    }
  }
});

/* ---------- raptorq ---------- */

describe("raptorq", () => {
  test("across the page's dials: the lost symbols are the ones listed, and it recovers exactly when the decoder reaches full rank", async () => {
    for (let drop = 0; drop <= 16; drop += 4) {
      for (let repair = 0; repair <= 16; repair += 4) {
        const run = await ok(raptorqRequest(drop, repair));
        expect(run.dropped).toHaveLength(drop);
        expect(run.symbols.filter((s: any) => s.dropped).map((s: any) => s.esi)).toEqual(run.dropped);
        expect(run.sent).toBe(run.k + repair);
        expect(run.received).toBe(run.sent - drop);
        expect(run.recovered).toBe(run.rank.deficit === 0);
      }
    }
  });
});

/* ---------- inputs ---------- */

describe("bad requests get an error, not a guess", () => {
  const bad: unknown[] = [
    "",
    "not json",
    "[]",
    "null",
    { op: 5 },
    { op: "nope" },
    { op: "hero", cancel_ms: 120.5 },
    { op: "hero", cancel_ms: "120" },
    { op: "hero", cancel: "everything" },
    { op: "hero", seed: 2 ** 53 },
    { op: "race", finish_ms: [] },
    { op: "race", finish_ms: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    { op: "race", finish_ms: [80, "40", 120] },
    { op: "race", finish_ms: [0, 40] },
    { op: "explore", workers: 5 },
    { op: "explore", fixed: "yes" },
    { op: "explore", max_runs: 0 },
    { op: "seeds", first: 2 ** 60 },
    { op: "seeds", count: 0 },
    { op: "leak", variant: "corect" },
    { op: "budget", outer_ms: 0 },
    { op: "budget", poll_quota: 1e6 },
    { op: "supervise", policy: "rest_for_one" },
    { op: "supervise", backoff_ms: 1e12 },
    { op: "raptorq", bytes: 1 << 20, symbol_size: 16 },
    { op: "raptorq", drop: 25 },
    { op: "raptorq", symbol_size: 8 },
  ];
  for (const request of bad) {
    test(JSON.stringify(request), async () => {
      const run = await engine(request);
      expect(Object.keys(run)).toEqual(["error"]);
      expect(run.error).toBeString();
    });
  }
});

/* ---------- the code the page shows ---------- */

describe("the engine code the page shows", () => {
  test("is the scenario's own code, without the engine's bookkeeping", () => {
    for (const name of ["race", "explore-bug", "explore-fixed", "leak-correct", "leak-leaky"]) {
      const code = snippet(name);
      expect(code.trim().length).toBeGreaterThan(0);
      expect(code).not.toMatch(/site:|ledger|\bact\(/);
    }
  });

  test("the leaky worker is the correct one without its abort", () => {
    const correct = snippet("leak-correct");
    const leaky = snippet("leak-leaky");
    expect(correct).toContain("lease.abort(ObligationAbortReason::Cancel);");
    expect(leaky).not.toContain("lease.abort(");
    const before = (code: string) => code.slice(0, code.indexOf("} else {"));
    expect(before(leaky)).toBe(before(correct));
  });
});
