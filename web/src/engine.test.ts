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
  ACTORS,
  ACTOR_CLIENTS,
  ACTOR_CRASHES,
  BREAKER,
  FOUNTAIN,
  HEDGE,
  HEDGE_SLOW,
  HERO,
  RAPTORQ,
  RAPTORQ_MAX_PAYLOAD,
  STORM,
  STORM_COUNTS,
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
  type CancelTarget,
  type HedgeRun,
  type HeroRun,
  type Oracle,
  type Policy,
  type Report,
  type StormRun,
  type SweepRun,
  type WordsRun,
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
const TIME_KEY = /^(t|arrival|opened|cancel_requested|close_begin|closed|spawned|completed|reserved|resolved|start|end|drained_at|deadline)$|_ns$/;
/** Every time in a response, with where it was found. (Budget's `completed` is a flag, the hero's a time.) */
function times(value: unknown, path = ""): [string, number][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => times(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, v]) => [
    ...(TIME_KEY.test(key) && typeof v === "number" ? [[`${path}.${key}`, v] as [string, number]] : []),
    ...times(v, `${path}.${key}`),
  ]);
}

/** The page's RaptorQ picture, standing in: 160 × 120 RGB, a gradient with seeded noise, base64. */
function picture(): string {
  const bytes = new Uint8Array(FOUNTAIN.width * FOUNTAIN.height * 3);
  let state = 0x2545f491;
  for (let i = 0; i < bytes.length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    bytes[i] = (i % 251) ^ (state >>> 24);
  }
  return Buffer.from(bytes).toString("base64");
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
  "raptorq, the page's picture": raptorqRequest(FOUNTAIN.loss, FOUNTAIN.repair, FOUNTAIN.seed, picture(), FOUNTAIN.symbol),
  storm: stormRequest(),
  "storm, nothing cancelled": stormRequest(STORM.requests, "none"),
  "storm, at the slider's start": stormRequest(STORM.requests, "server", STORM.min),
  "storm, at the slider's end": stormRequest(STORM.requests, "server", STORM.max),
  ...Object.fromEntries(STORM_COUNTS.map((n) => [`storm, ${n} requests`, stormRequest(n)])),
  actors: actorsRequest(),
  "actors, no crash": actorsRequest(0),
  "actors, 6 clients of 12 calls": actorsRequest(ACTORS.crash_at, 6, 12),
  words: wordsRequest(wordsOf(TWO_CITIES)),
  "words, at the slider's start": wordsRequest(wordsOf(TWO_CITIES), WORDS.min),
  "words, at the slider's end": wordsRequest(wordsOf(TWO_CITIES), WORDS.max),
  "words, one word": wordsRequest(["hello"]),
  sweep: sweepRequest("correct", 1, 8),
  "sweep, the bug": sweepRequest("buggy", 1, 8),
  "sweep, one seed in detail": sweepRequest("buggy", 9, 1, true),
};

/**
 * Requests whose runs last past a virtual second (the hedge's arrivals span its request count in ms; the
 * breaker's run is seconds long): the same checks, with times bounded by the run's own end instead.
 */
const LONG: Record<string, object> = {
  hedge: hedgeRequest(),
  "hedge, at the slider's start": hedgeRequest(HEDGE.min),
  "hedge, at the slider's end": hedgeRequest(HEDGE.max),
  ...Object.fromEntries(HEDGE_SLOW.map((pct) => [`hedge, ${pct}% slow`, hedgeRequest(HEDGE.hedge_ms, pct)])),
  breaker: breakerRequest(),
  "breaker, none": breakerRequest(false),
  "breaker, the shortest outage": breakerRequest(true, BREAKER.min),
  "breaker, the longest outage": breakerRequest(true, BREAKER.max),
  "breaker, none, the longest outage": breakerRequest(false, BREAKER.max),
};

describe("every long run the page makes", () => {
  for (const [name, request] of Object.entries(LONG)) {
    test(`${name}: succeeds, and repeats exactly apart from the wall-clock fields`, async () => {
      const first = await ok(request);
      const second = await ok(request);
      expect(withoutWallClock(second)).toEqual(withoutWallClock(first));
    });
    test(`${name}: every time is whole virtual nanoseconds, within the run`, async () => {
      const run = await ok(request);
      const end = run.report.now_ns;
      // Latencies are durations within the run; a total of time waited is not a time, and buckets are a grid.
      const all = [...times(run), ...(run.baseline?.latency_ns ?? []), ...(run.hedged?.latency_ns ?? [])]
        .map((x) => (Array.isArray(x) ? x : ["latency", x]) as [string, number])
        .filter(([where]) => !where.endsWith("time_waiting_on_failures_ns"));
      for (const [where, t] of all) {
        expect({ where, t, whole: Number.isSafeInteger(t), within: t >= 0 && t <= end }).toEqual({ where, t, whole: true, within: true });
      }
    });
  }
});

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

/* ---------- raptorq: the page's own bytes ---------- */

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
/** `n` bytes from a small seeded generator. */
function bytesOf(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let state = seed >>> 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

describe("raptorq with a payload", () => {
  test("the page's picture: 57,600 bytes in 960-byte symbols, 20 repair, 16 lost, comes back byte for byte", async () => {
    const payload = picture();
    const run = await ok(raptorqRequest(16, FOUNTAIN.repair, FOUNTAIN.seed, payload, FOUNTAIN.symbol));
    expect(run).toMatchObject({ bytes: 57_600, symbol_size: 960, k: 60, sent: 80, received: 64, recovered: true, detail: "decoded" });
    expect(run.dropped).toHaveLength(16);
    expect(run.decoded).toBe(payload);
  });

  test("any length round-trips, whatever its base64 padding", async () => {
    for (const n of [1, 2, 3, 4, 1000, 4097]) {
      const payload = base64(bytesOf(n, n));
      const run = await ok({ op: "raptorq", payload, return_bytes: true, symbol_size: 16, repair: 4, drop: 3, seed: 9 });
      expect(run.bytes).toBe(n);
      expect(run.recovered).toBe(true);
      expect(run.decoded).toBe(payload);
    }
  });

  test("the most the page may send round-trips; one byte more is refused", async () => {
    const most = await ok({ ...raptorqRequest(0, 4, 1, base64(bytesOf(RAPTORQ_MAX_PAYLOAD))), symbol_size: 1024 });
    expect(most.bytes).toBe(RAPTORQ_MAX_PAYLOAD);
    expect(most.recovered).toBe(true);
    const over = await engine(raptorqRequest(0, 4, 1, base64(bytesOf(RAPTORQ_MAX_PAYLOAD + 1))));
    expect(Object.keys(over)).toEqual(["error"]);
  });

  test("the same seed and size lose the same symbols, given bytes or not", async () => {
    const payload = base64(bytesOf(RAPTORQ.bytes));
    const given = await ok(raptorqRequest(RAPTORQ.drop, RAPTORQ.repair, RAPTORQ.seed, payload));
    const seeded = await ok(raptorqRequest());
    expect(given.dropped).toEqual(seeded.dropped);
    expect(given.symbols).toEqual(seeded.symbols);
  });

  test("bytes come back only when asked for, and only when recovered", async () => {
    expect((await ok(raptorqRequest())).decoded).toBeUndefined();
    const payload = base64(bytesOf(5000));
    const asked = { op: "raptorq", payload, symbol_size: 100, repair: 0, drop: 10, seed: 3 };
    const lost = await ok({ ...asked, return_bytes: true });
    expect(lost.recovered).toBe(false);
    expect(lost.decoded).toBeUndefined();
    expect((await ok({ ...asked, drop: 0 })).decoded).toBeUndefined();
  });
});

/* ---------- storm ---------- */

/** What each kind of task works, and cleans up for if cancelled, in whole ms (engine/src/main.rs `storm_plan`). */
const STORM_WORK = { handler: [10, 120], db: [20, 220], upload: [60, 300] } as const;
const STORM_CLEANUP = { handler: [1, 6], db: [4, 18], upload: [2, 10] } as const;
const HELD = { handler: "send_permit", db: "transaction", upload: "io_op" } as const;
const inRange = (ns: number, [lo, hi]: readonly [number, number]) => ns % MS === 0 && ns >= lo * MS && ns <= hi * MS;

/** Everything a storm run must satisfy, whatever was asked: the protocol's order, from arrival to the server's close. */
function checkStorm(run: StormRun, n: number) {
  expect(run.report.oracles.filter((o) => !o.passed)).toEqual([]);
  expect(run.report).toMatchObject({ quiescent: true, lab_test_passed: true });
  const { server, requests, tasks, obligations, finalizers, totals } = run;
  // The cancel, if the server was still open to receive one.
  const c = server.cancel_requested;
  expect(server.opened).toBe(0);
  expect(server.closed).toBe(run.report.now_ns);
  expect(requests).toHaveLength(n);
  requests.forEach((q, i) => {
    if (i > 0) expect(q.arrival).toBeGreaterThanOrEqual(requests[i - 1]!.arrival);
    expect(q.arrival).toBeLessThan(320 * MS);
    // Arrivals fall on odd nanoseconds, a cancel on a whole millisecond: never the same instant.
    expect(q.arrival % 2).toBe(1);
    // Accepted exactly when it arrived before the cancel.
    expect(q.accepted).toBe(c === null || q.arrival < c);
    if (!q.accepted) {
      expect(q).toMatchObject({ opened: null, cancel_requested: null, close_begin: null, closed: null, tasks: [] });
      return;
    }
    // Its region opened the instant it arrived, and closed before the server did.
    expect(q.opened).toBe(q.arrival);
    expect(q.close_begin!).toBeGreaterThanOrEqual(q.opened!);
    expect(q.closed!).toBeGreaterThan(q.close_begin!);
    expect(q.closed!).toBeLessThan(server.closed!);
    // The server's cancel reaches the request's region if it was still open.
    expect(q.cancel_requested).toBe(c !== null && q.closed! > c ? c : null);
    const own = q.tasks.map((k) => tasks[k]!);
    expect(own.map((k) => k.kind)).toEqual(own.length === 3 ? ["handler", "db", "upload"] : ["handler", "db"]);
    for (const k of own) {
      expect(k.r).toBe(i);
      expect(k.spawned).toBe(q.opened!);
      expect(k.completed).toBeLessThanOrEqual(q.closed!);
      if (k.cancel_requested !== null) {
        // Cancelled mid-work: it cleaned up for its own time after the cancel, then ended.
        expect(k.cancel_requested).toBe(c!);
        expect(k.outcome).toBe("cancelled");
        expect(inRange(k.cleanup_ns! - c!, STORM_CLEANUP[k.kind])).toBe(true);
        expect(k.completed).toBe(k.cleanup_ns!);
      } else {
        expect(k.outcome).toBe("ok");
        expect(k.cleanup_ns).toBeNull();
        expect(inRange(k.completed - k.spawned, STORM_WORK[k.kind])).toBe(true);
        if (c !== null) expect(k.completed).toBeLessThan(c);
      }
    }
    // Its finalizer ran once, after its last task, and the region closed as it ended.
    const mine = finalizers.filter((f) => f.r === i);
    expect(mine).toHaveLength(1);
    const f = mine[0]!;
    expect(f.start).toBe(Math.max(...own.map((k) => k.completed)));
    expect(inRange(f.end - f.start, [1, 3])).toBe(true);
    expect(f.end).toBe(q.closed!);
  });
  // One obligation per task, of its kind: committed by the tasks that finished, aborted after cleanup by the cancelled.
  expect(obligations).toHaveLength(tasks.length);
  expect(new Set(obligations.map((o) => o.task)).size).toBe(tasks.length);
  for (const o of obligations) {
    const k = tasks[o.task]!;
    expect(o).toMatchObject({ r: k.r, kind: HELD[k.kind], reserved: k.spawned, state: k.outcome === "ok" ? "committed" : "aborted" });
    expect(o.resolved).toBe(k.outcome === "ok" ? k.completed : k.cleanup_ns!);
  }
  // The server finalizes after the last request closed, and closes last.
  const serverFinalizer = finalizers.filter((f) => f.r === null);
  expect(serverFinalizer).toHaveLength(1);
  const lastRequest = Math.max(0, ...requests.filter((q) => q.accepted).map((q) => q.closed!));
  expect(serverFinalizer[0]!.start).toBeGreaterThanOrEqual(lastRequest);
  expect(serverFinalizer[0]!.end - serverFinalizer[0]!.start).toBe(4 * MS);
  expect(serverFinalizer[0]!.end).toBe(server.closed!);
  expect(finalizers).toHaveLength(requests.filter((q) => q.accepted).length + 1);
  const count = <T,>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;
  expect(totals).toEqual({
    requests: n,
    accepted: count(requests, (q) => q.accepted),
    refused: count(requests, (q) => !q.accepted),
    tasks: tasks.length,
    ok: count(tasks, (k) => k.outcome === "ok"),
    cancelled: count(tasks, (k) => k.outcome === "cancelled"),
    obligations: obligations.length,
    committed: count(obligations, (o) => o.state === "committed"),
    aborted: count(obligations, (o) => o.state === "aborted"),
    leaked: 0,
  });
  expect(totals.ok + totals.cancelled).toBe(totals.tasks);
}

describe("storm", () => {
  test("the page's run: cancelled at 160 ms, mid-storm; the requests still open drain, clean up, finalize and close one by one, the server last", async () => {
    const run: StormRun = await ok(stormRequest());
    checkStorm(run, STORM.requests);
    expect(run.server.cancel_requested).toBe(STORM.at * MS);
    expect(run.totals.refused).toBeGreaterThan(0);
    expect(run.totals.ok).toBeGreaterThan(0);
    expect(run.totals.cancelled).toBeGreaterThan(0);
    // The cancelled requests' regions close at their own times, each after its slowest cleanup and its finalizer.
    const cancelled = run.requests.filter((q) => q.cancel_requested !== null);
    expect(cancelled.length).toBeGreaterThan(10);
    expect(new Set(cancelled.map((q) => q.closed)).size).toBeGreaterThan(5);
    for (const q of cancelled) expect(q.closed!).toBeGreaterThan(STORM.at * MS);
  });

  test("across the cancel slider, and at every request count the page offers, every run keeps the protocol's order", async () => {
    for (let at = STORM.min; at <= STORM.max; at += 50) checkStorm(await ok(stormRequest(STORM.requests, "server", at)), STORM.requests);
    for (const n of STORM_COUNTS) {
      checkStorm(await ok(stormRequest(n)), n);
      checkStorm(await ok(stormRequest(n, "none")), n);
    }
  });

  test("nothing cancelled: every request is accepted, finishes its work and commits", async () => {
    const run: StormRun = await ok(stormRequest(STORM.requests, "none"));
    checkStorm(run, STORM.requests);
    expect(run.totals).toMatchObject({ accepted: STORM.requests, refused: 0, cancelled: 0, aborted: 0 });
    expect(run.server.cancel_requested).toBeNull();
  });

  test("a cancel at 0 ms refuses every request, and the server still finalizes and closes", async () => {
    const run: StormRun = await ok(stormRequest(STORM.requests, "server", 0));
    checkStorm(run, STORM.requests);
    expect(run.totals).toMatchObject({ accepted: 0, refused: STORM.requests, tasks: 0, obligations: 0 });
    expect(run.server).toEqual({ opened: 0, cancel_requested: 0, close_begin: 0, closed: 4 * MS });
  });

  test("a cancel that falls due after the server closed changes nothing", async () => {
    const none = await ok(stormRequest(STORM.requests, "none"));
    const late = await ok(stormRequest(STORM.requests, "server", 1000));
    expect(late.requests).toEqual(none.requests);
    expect(late.tasks).toEqual(none.tasks);
    expect(late.server).toEqual(none.server);
  });

  test("cancel_ms outside 0 to 1000 is clamped, and the response says which time ran", async () => {
    for (const [asked, ran] of [[-5, 0], [1e9, 1000]] as const) {
      const run = await ok({ ...stormRequest(), cancel_ms: asked });
      expect(run.cancel_ms).toBe(ran);
      expect(withoutWallClock(run)).toEqual(withoutWallClock(await ok(stormRequest(STORM.requests, "server", ran))));
    }
  });

  test("the largest storm, 400 requests, keeps the same order, in under 250 KB", async () => {
    const text = await runWasi(module, JSON.stringify(stormRequest(400)));
    expect(text.length).toBeLessThan(250_000);
    checkStorm(JSON.parse(text), 400);
  });
});

/* ---------- hedge ---------- */

/** The nearest-rank percentile, as the engine computes it. */
const nearestRank = (latencies: number[], p: number) => {
  const sorted = [...latencies].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((sorted.length * p) / 100)) - 1]!;
};

function checkHedge(run: HedgeRun, n: number, hedgeMs: number) {
  expect(run.report.oracles.filter((o) => !o.passed)).toEqual([]);
  expect(run.report).toMatchObject({ quiescent: true, lab_test_passed: true });
  expect(run.baseline.oracles_passed).toBe(true);
  const { baseline, hedged } = run;
  expect(baseline.latency_ns).toHaveLength(n);
  expect(hedged.latency_ns).toHaveLength(n);
  for (const side of [baseline, hedged]) {
    expect([side.p50, side.p95, side.p99, side.max]).toEqual([50, 95, 99, 100].map((p) => nearestRank(side.latency_ns, p)));
  }
  // The same primaries in both runs: a backup starts exactly when the primary is slower than the hedge delay.
  const slow = baseline.latency_ns.map((l) => l > hedgeMs * MS);
  expect(hedged.hedges).toBe(slow.filter(Boolean).length);
  let faster = 0;
  baseline.latency_ns.forEach((b, i) => {
    const h = hedged.latency_ns[i]!;
    // Hedging never slows a request; it changes only the hedged ones, and those only when the backup wins.
    if (!slow[i]) expect(h).toBe(b);
    else expect(h).toBeLessThanOrEqual(b);
    if (h < b) {
      faster++;
      expect(h).toBeGreaterThan(hedgeMs * MS);
    }
  });
  expect(hedged.backup_wins).toBe(faster);
  // Every hedge had a loser, and each was cancelled and drained: its lease aborted, its region closed.
  expect(hedged.losers_drained).toBe(hedged.hedges);
  expect(baseline.obligations).toEqual({ committed: n, aborted: 0, leaked: 0 });
  expect(hedged.obligations).toEqual({ committed: n, aborted: hedged.hedges, leaked: 0 });
  expect(hedged.extra_load_pct).toBe(Math.round((hedged.hedges * 10_000) / n) / 100);
}

describe("hedge", () => {
  test("the page's run: hedging after 40 ms cuts p99 from the slow replicas' to just past the delay, for a few percent more calls", async () => {
    const run: HedgeRun = await ok(hedgeRequest());
    checkHedge(run, HEDGE.requests, HEDGE.hedge_ms);
    expect(run.hedged.p99).toBeLessThan(run.baseline.p99);
    expect(run.baseline.p99).toBeGreaterThan(180 * MS);
    expect(run.hedged.p99).toBeLessThan(100 * MS);
    expect(run.hedged.p50).toBeLessThanOrEqual(run.baseline.p50);
    expect(run.hedged.hedges).toBeGreaterThan(0);
    expect(run.hedged.extra_load_pct).toBeLessThan(15);
  });

  test("across the delay slider and the slow shares the page offers, the same accounting holds", async () => {
    for (const hedge of [HEDGE.min, 20, HEDGE.max]) checkHedge(await ok(hedgeRequest(hedge)), HEDGE.requests, hedge);
    for (const pct of HEDGE_SLOW) checkHedge(await ok(hedgeRequest(HEDGE.hedge_ms, pct)), HEDGE.requests, HEDGE.hedge_ms);
  });

  test("the largest run, 2000 requests, and every request hedged", async () => {
    checkHedge(await ok(hedgeRequest(HEDGE.hedge_ms, HEDGE.slow_pct, 2000)), 2000, HEDGE.hedge_ms);
    const all: HedgeRun = await ok(hedgeRequest(1, 50, 200));
    checkHedge(all, 200, 1);
    expect(all.hedged.hedges).toBe(200);
  });
});

/* ---------- breaker ---------- */

const STATE_NEXT: Record<string, string[]> = { closed: ["open"], open: ["half_open"], half_open: ["open", "closed"] };

function checkBreaker(run: BreakerRun, req: ReturnType<typeof breakerRequest>) {
  expect(run.report.oracles.filter((o) => !o.passed)).toEqual([]);
  expect(run.report).toMatchObject({ quiescent: true, lab_test_passed: true });
  const { buckets, totals } = run;
  const n = (req.rps * req.duration_ms) / 1000;
  expect(totals.offered).toBe(n);
  expect(totals.ok + totals.failed + totals.rejected).toBe(n);
  const columns = [buckets.offered, buckets.ok, buckets.failed, buckets.rejected, buckets.in_flight, buckets.p95_ns];
  for (const column of columns) expect(column).toHaveLength(buckets.t_ns.length);
  buckets.t_ns.forEach((t, i) => expect(t).toBe(i * 50 * MS));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  expect([sum(buckets.offered), sum(buckets.ok), sum(buckets.failed), sum(buckets.rejected)]).toEqual([n, totals.ok, totals.failed, totals.rejected]);
  buckets.p95_ns.forEach((p, i) => {
    expect(p === null).toBe(buckets.ok[i]! + buckets.failed[i]! === 0);
    if (p !== null) expect(p).toBeLessThanOrEqual(300 * MS);
  });
  for (const f of buckets.in_flight) expect(f).toBeGreaterThanOrEqual(0);
  // Every failure is a call that hung until its 300 ms timeout, then was cancelled and drained.
  expect(totals.time_waiting_on_failures_ns).toBe(totals.failed * 300 * MS);
  expect(run.obligations).toEqual({ committed: totals.ok, aborted: totals.failed, leaked: 0 });
  expect(run).toMatchObject({ rps: req.rps, duration_ms: req.duration_ms, outage_start_ms: req.outage_start_ms, outage_ms: req.outage_ms, breaker: req.breaker, timeout_ms: 300 });
  if (!req.breaker) {
    expect(run.states).toEqual([]);
    expect(totals.rejected).toBe(0);
    // Without a breaker every call made during the outage hangs and fails.
    let during = 0;
    for (let i = 0; i < n; i++) {
      const arrival = Math.floor((i * 1e9) / req.rps);
      if (arrival >= req.outage_start_ms * MS && arrival < (req.outage_start_ms + req.outage_ms) * MS) during++;
    }
    expect(totals.failed).toBe(during);
    return;
  }
  expect(run.states[0]).toEqual({ t: 0, state: "closed" });
  run.states.forEach((s, i) => {
    if (i === 0) return;
    const before = run.states[i - 1]!;
    expect(STATE_NEXT[before.state]).toContain(s.state);
    expect(s.t).toBeGreaterThanOrEqual(before.t);
  });
}

describe("breaker", () => {
  test("the page's run: the breaker opens during the outage, probes, and closes once the service is back", async () => {
    const req = breakerRequest();
    const run: BreakerRun = await ok(req);
    checkBreaker(run, req);
    const outageStart = BREAKER.outage_start_ms * MS;
    const outageEnd = (BREAKER.outage_start_ms + BREAKER.outage_ms) * MS;
    expect(run.states.map((s) => s.state)).toEqual(["closed", "open", "half_open", "open", "half_open", "closed"]);
    // It opens once `threshold` calls in a row have timed out: no sooner than 300 ms into the outage.
    const opened = run.states[1]!.t;
    expect(opened).toBeGreaterThanOrEqual(outageStart + 300 * MS);
    expect(opened).toBeLessThan(outageEnd);
    // Each probe waits out the cooldown; it closes only after the outage.
    run.states.forEach((s, i) => {
      if (s.state === "half_open") expect(s.t - run.states[i - 1]!.t).toBeGreaterThanOrEqual(BREAKER.cooldown_ms * MS);
    });
    expect(run.states.at(-1)!.t).toBeGreaterThan(outageEnd);
    expect(run.totals.rejected).toBeGreaterThan(0);
  });

  test("next to no breaker, it fails fast: far fewer failures and far less time waiting on them, for the calls it turns away while it waits to close", async () => {
    const withBreaker: BreakerRun = await ok(breakerRequest(true));
    const without: BreakerRun = await ok(breakerRequest(false));
    checkBreaker(without, breakerRequest(false));
    expect(withBreaker.totals.failed).toBeLessThan(without.totals.failed / 2);
    expect(withBreaker.totals.time_waiting_on_failures_ns).toBeLessThan(without.totals.time_waiting_on_failures_ns / 2);
    // Both runs make the same calls with the same answer times. The only answers the breaker costs are calls it
    // rejected after the service came back (the outage ends on a bucket boundary).
    const back = (BREAKER.outage_start_ms + BREAKER.outage_ms) / 50;
    const rejectedAfter = withBreaker.buckets.rejected.slice(back).reduce((a, b) => a + b, 0);
    expect(rejectedAfter).toBeGreaterThan(0);
    expect(without.totals.ok - withBreaker.totals.ok).toBe(rejectedAfter);
  });

  test("across the outage slider, with and without the breaker, the accounting holds, and the breaker opens and closes again inside the run", async () => {
    for (let outage = BREAKER.min; outage <= BREAKER.max; outage += 200) {
      for (const breaker of [true, false]) {
        const req = breakerRequest(breaker, outage);
        const run: BreakerRun = await ok(req);
        checkBreaker(run, req);
        // The page says the breaker fails fast and recovers on its own, at every outage its slider offers.
        if (breaker) {
          expect(run.states.some((s) => s.state === "open")).toBe(true);
          expect(run.states.at(-1)!.state).toBe("closed");
        }
      }
    }
  });

  test("no outage: every call answers, and the breaker never leaves closed", async () => {
    const req = breakerRequest(true, 0);
    const run: BreakerRun = await ok(req);
    checkBreaker(run, req);
    expect(run.totals).toMatchObject({ failed: 0, rejected: 0, ok: run.totals.offered });
    expect(run.states).toEqual([{ t: 0, state: "closed" }]);
  });

  test("in_flight is the most calls open at once in each bucket; a call that ends at a bucket's first instant is not open in it", async () => {
    // The whole run is an outage, with no breaker: every call is open from its arrival to exactly 300 ms later. Every
    // sixth arrival, and so its timeout, falls on a bucket boundary, and after the last arrival the calls only drain.
    const req = { ...breakerRequest(false), outage_start_ms: 0, outage_ms: BREAKER.duration_ms };
    const run: BreakerRun = await ok(req);
    checkBreaker(run, req);
    const n = (req.rps * req.duration_ms) / 1000;
    const calls = Array.from({ length: n }, (_, i) => Math.floor((i * 1e9) / req.rps)).map((start) => [start, start + 300 * MS] as const);
    const last = run.buckets.t_ns.length - 1;
    const expected = run.buckets.t_ns.map((first, b) => {
      // The count can change only at the bucket's first instant and at a start or end inside it.
      const end = b === last ? Infinity : first + 50 * MS;
      const instants = [first, ...calls.flat().filter((t) => t > first && t < end)];
      return Math.max(...instants.map((t) => calls.filter(([start, stop]) => start <= t && t < stop).length));
    });
    expect(run.buckets.in_flight).toEqual(expected);
  });
});

/* ---------- actors ---------- */

type ActorsReq = ReturnType<typeof actorsRequest>;
const CALL_LABEL = /^(?:deposit (\d+)|balance)$/;

/** What every actors run must satisfy, crash or not. */
function checkActors(run: ActorsRun, req: ActorsReq) {
  expect(run.report.oracles.filter((o) => !o.passed)).toEqual([]);
  expect(run.report).toMatchObject({ quiescent: true, lab_test_passed: true });
  expect(run).toMatchObject({ clients: req.clients, calls: req.calls, crash_at: req.crash_at, seed: req.seed, backoff_ms: 20 });
  expect(run.lanes).toEqual(["ledger", ...Array.from({ length: req.clients }, (_, i) => `client-${i + 1}`), "monitor"]);
  const [ledger, monitor] = [0, req.clients + 1];
  const isClient = (lane: number) => lane >= 1 && lane <= req.clients;
  const { messages, totals: t } = run;
  const of = (kind: string) => messages.filter((m) => m.kind === kind);
  // Each row is an arrow forward in time between the lanes its kind names; rows come in the order sent.
  messages.forEach((m, i) => {
    if (m.handled !== null) expect(m.handled).toBeGreaterThanOrEqual(m.sent);
    if (m.done !== null) expect(m.done).toBeGreaterThanOrEqual(m.handled ?? m.sent);
    if (i > 0) expect(m.sent).toBeGreaterThanOrEqual(messages[i - 1]!.sent);
    const [from, to] = { call: ["client", ledger], cast: ["client", ledger], reply: [ledger, "client"], error: [ledger, "client"], down: [ledger, monitor], crash: [ledger, ledger], restart: [ledger, ledger] }[m.kind];
    expect(from === "client" ? isClient(m.from) : m.from === from).toBe(true);
    expect(to === "client" ? isClient(m.to) : m.to === to).toBe(true);
  });
  // The totals are the rows, counted. Every call is answered in the end: each failed one is retried.
  const calls = of("call");
  expect(t.calls).toBe(calls.length);
  expect(t.calls_ok).toBe(calls.filter((c) => c.ok).length);
  expect(t.calls_ok + t.calls_failed).toBe(t.calls);
  expect(t.calls_ok).toBe(req.clients * req.calls);
  expect(t.retries).toBe(t.calls_failed);
  expect([t.casts, t.replies, t.downs, t.restarts]).toEqual([of("cast").length, of("reply").length, of("down").length, of("restart").length]);
  expect(t.replies).toBe(t.calls_ok);
  expect(of("error")).toHaveLength(t.calls_failed);
  // Every reply obligation is resolved: committed with its reply, or aborted when a call that reached the ledger
  // failed. A call refused by a stopped server reserved none.
  expect(t.leaked).toBe(0);
  expect(t.committed).toBe(t.calls_ok);
  expect(t.aborted).toBe(of("error").filter((e) => e.label !== "error: server stopped").length);
  expect(run.obligations).toHaveLength(t.committed + t.aborted);
  for (const o of run.obligations) {
    const call = messages[o.call]!;
    expect(call.kind).toBe("call");
    expect(o.reserved).toBe(call.sent);
    expect(o.resolved).not.toBeNull();
    expect(o.resolved!).toBeLessThanOrEqual(call.done!);
    expect(o.state).toBe(call.ok ? "committed" : "aborted");
  }
  // Each generation starts from 0: every reply is its balance after the calls it handled before, and it stops with
  // the sum of the deposits it answered.
  expect(run.generations.map((g) => g.gen)).toEqual(run.generations.map((_, i) => i + 1));
  for (const g of run.generations) {
    const answered = calls.filter((c) => c.gen === g.gen && c.ok).sort((a, b) => a.handled! - b.handled!);
    let balance = 0;
    for (const call of answered) {
      balance += Number(CALL_LABEL.exec(call.label)![1] ?? 0);
      const reply = of("reply").find((r) => r.to === call.from && r.handled === call.done)!;
      expect(reply).toMatchObject({ label: `balance ${balance}`, gen: g.gen });
      expect(reply.sent - call.handled!).toBeGreaterThanOrEqual(MS);
    }
    expect(g.balance).toBe(balance);
    expect(g.end).toBeGreaterThanOrEqual(g.start);
  }
  // The application stops once every client is done: the last generation is cancelled, not failed.
  expect(run.generations.at(-1)!.outcome).toBe("cancelled");
}

/** A run whose ledger crashed: once, on the `crash_at`-th call it handled, and was restarted once. */
function checkCrash(run: ActorsRun, req: ActorsReq) {
  const { messages, totals: t } = run;
  const of = (kind: string) => messages.filter((m) => m.kind === kind);
  expect(t).toMatchObject({ restarts: 1, downs: 1 });
  expect(run.generations.map((g) => g.outcome)).toEqual(["err", "cancelled"]);
  const [first, second] = run.generations as [ActorsRun["generations"][0], ActorsRun["generations"][0]];
  const [crash] = of("crash");
  expect(of("crash")).toHaveLength(1);
  // The calls the ledger handled, generation after generation: the crash_at-th fails, unanswered.
  const handled = of("call")
    .filter((c) => c.handled !== null)
    .sort((a, b) => a.handled! - b.handled!);
  const failedOn = handled[req.crash_at - 1]!;
  expect(crash!.label).toBe(`crash: ${failedOn.label}`);
  expect(failedOn).toMatchObject({ ok: false, gen: 1, done: crash!.sent });
  // Its reply obligation is aborted as the handler fails: never leaked.
  expect(run.obligations.find((o) => o.call === messages.indexOf(failedOn))).toMatchObject({ state: "aborted", resolved: crash!.sent });
  // The generation ends in that instant; the runtime sends the monitor its DOWN then.
  expect(first.end).toBe(crash!.sent);
  expect(crash!.done).toBe(first.end);
  expect(of("down")).toEqual([
    { kind: "down", from: 0, to: req.clients + 1, sent: first.end, handled: first.end, done: null, label: "DOWN: cancelled (user: ledger crashed)", ok: false, gen: 1 },
  ]);
  // The supervisor starts generation 2 after its 20 ms backoff; clients call it once it is up.
  expect(second.start - first.end).toBe(20 * MS);
  expect(of("restart")).toEqual([{ kind: "restart", from: 0, to: 0, sent: first.end, handled: second.start, done: second.up, label: "restart: generation 2", ok: true, gen: 2 }]);
  for (const call of of("call")) {
    if (call.gen === 1 && call.handled !== null) expect(call.handled).toBeLessThanOrEqual(crash!.sent);
    if (call.gen === 2) expect(call.sent).toBeGreaterThanOrEqual(second.up!);
    if (!call.ok) expect(call.gen).toBe(1);
  }
}

function checkNoCrash(run: ActorsRun) {
  expect(run.generations.map((g) => g.outcome)).toEqual(["cancelled"]);
  expect(run.messages.filter((m) => ["crash", "restart", "down", "error"].includes(m.kind))).toEqual([]);
  expect(run.totals).toMatchObject({ restarts: 0, downs: 0, calls_failed: 0, retries: 0, aborted: 0 });
}

describe("actors", () => {
  test("the page's run: the ledger crashes on its 7th call; that reply is aborted, not leaked; one DOWN, one restart 20 ms later, and every call is answered", async () => {
    const req = actorsRequest();
    const run: ActorsRun = await ok(req);
    checkActors(run, req);
    checkCrash(run, req);
    expect(req).toMatchObject({ clients: 4, calls: 5, crash_at: 7 });
    // A call queued behind the one that failed is aborted in the drain, and its caller retries too.
    expect(run.messages.some((m) => m.label === "error: aborted in drain")).toBe(true);
  });

  test("every client count and crash point the page offers: one restart when it crashes, none when it doesn't, nothing leaked, every oracle passing", async () => {
    for (const clients of ACTOR_CLIENTS) {
      for (const [crash_at] of ACTOR_CRASHES) {
        const req = actorsRequest(crash_at, clients);
        const run: ActorsRun = await ok(req);
        checkActors(run, req);
        if (crash_at > 0) checkCrash(run, req);
        else checkNoCrash(run);
      }
    }
  });

  test("a crash point past every call the ledger handles never comes; the very last call can still crash it", async () => {
    const past = actorsRequest(11, 2, 5);
    const none: ActorsRun = await ok(past);
    checkActors(none, past);
    checkNoCrash(none);
    const last = actorsRequest(72, 6, 12);
    const run: ActorsRun = await ok(last);
    checkActors(run, last);
    checkCrash(run, last);
  });

  test("the largest run, 6 clients of 12 calls, crashing on the first call, keeps the same accounting in under 50 KB", async () => {
    const req = actorsRequest(1, 6, 12);
    const run: ActorsRun = await ok(req);
    checkActors(run, req);
    checkCrash(run, req);
    expect(JSON.stringify(run).length).toBeLessThan(50_000);
  });

  test("other seeds: other workloads, the same guarantees", async () => {
    const fingerprints = new Set<string>();
    for (let seed = 1; seed <= 8; seed++) {
      const req = actorsRequest(ACTORS.crash_at, ACTORS.clients, ACTORS.calls, seed);
      const run: ActorsRun = await ok(req);
      checkActors(run, req);
      checkCrash(run, req);
      fingerprints.add(run.report.trace_fingerprint);
    }
    expect(fingerprints.size).toBe(8);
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
    { op: "raptorq", payload: "not base64" },
    { op: "raptorq", payload: "QUJD\n" },
    { op: "raptorq", payload: "QQ=" },
    { op: "raptorq", payload: "QR==" },
    { op: "raptorq", payload: "Q===" },
    { op: "raptorq", payload: "QQ==QQ==" },
    { op: "raptorq", payload: "" },
    { op: "raptorq", payload: 5 },
    { op: "raptorq", payload: "QUJD", bytes: 4 },
    { op: "raptorq", payload: "QUJD", return_bytes: "yes" },
    { op: "storm", requests: 0 },
    { op: "storm", requests: 401 },
    { op: "storm", cancel: "request-2" },
    { op: "storm", cancel_ms: "160" },
    { op: "storm", cancel_ms: 160.5 },
    { op: "storm", seed: -1 },
    { op: "hedge", requests: 9 },
    { op: "hedge", requests: 2001 },
    { op: "hedge", hedge_ms: 0 },
    { op: "hedge", hedge_ms: 501 },
    { op: "hedge", slow_pct: 51 },
    { op: "hedge", slow_pct: "6" },
    { op: "breaker", rps: 19 },
    { op: "breaker", rps: 401 },
    { op: "breaker", duration_ms: 499 },
    { op: "breaker", duration_ms: 6001 },
    { op: "breaker", outage_start_ms: 6001 },
    { op: "breaker", outage_ms: 4001 },
    { op: "breaker", threshold: 0 },
    { op: "breaker", threshold: 51 },
    { op: "breaker", cooldown_ms: 19 },
    { op: "breaker", cooldown_ms: 3001 },
    { op: "breaker", breaker: "yes" },
    { op: "actors", clients: 1 },
    { op: "actors", clients: 7 },
    { op: "actors", clients: 4.5 },
    { op: "actors", calls: 1 },
    { op: "actors", calls: 13 },
    { op: "actors", crash_at: 73 },
    { op: "actors", crash_at: -1 },
    { op: "actors", crash_at: "7" },
    { op: "actors", seed: 2 ** 53 },
  ];
  for (const request of bad) {
    test(JSON.stringify(request), async () => {
      const run = await engine(request);
      expect(Object.keys(run)).toEqual(["error"]);
      expect(run.error).toBeString();
    });
  }
});

/* ---------- words ---------- */

describe("words", () => {
  const text = wordsOf(TWO_CITIES);
  test("the page's run: the dropped send loses words, silently; reserve-then-send delivers every one, in order", async () => {
    const run: WordsRun = await ok(wordsRequest(text));
    expect(run.count).toBe(text.length);
    const d = run.dropped;
    const r = run.reserved;
    expect(d.lost.length).toBeGreaterThan(0);
    // Every word either arrived or was lost, once.
    expect(new Set([...d.arrived, ...d.lost].map(([i]) => i)).size).toBe(text.length);
    expect(d.arrived.length + d.lost.length).toBe(text.length);
    // Each tick that won lost exactly one word.
    expect(d.ticks).toBe(d.lost.length);
    expect(r.arrived.map(([i]) => i)).toEqual(text.map((_, i) => i));
    expect(r.lost).toEqual([]);
    expect(r.in_order).toBe(true);
    // The dropped writer's loss is no oracle's business: both runs end clean.
    expect(d.oracles_passed && r.oracles_passed).toBe(true);
  });
  test("across the slider, reserve-then-send never loses a word, and a longer wait never loses more with the dropped send", async () => {
    let before = Infinity;
    for (let tick = WORDS.min; tick <= WORDS.max; tick += 3) {
      const run: WordsRun = await ok(wordsRequest(text, tick));
      expect(run.reserved.arrived.length).toBe(text.length);
      expect(run.dropped.lost.length).toBeLessThanOrEqual(before);
      before = run.dropped.lost.length;
    }
  });
  test("arrival times rise, and every word that arrived came under its own number", async () => {
    const run: WordsRun = await ok(wordsRequest(text));
    for (const lane of [run.dropped, run.reserved]) {
      const t = lane.arrived.map(([, at]) => at);
      expect(t).toEqual([...t].sort((a, b) => a - b));
      expect(Math.max(...t)).toBeLessThanOrEqual(lane.end_ns);
    }
  });
  test("bad texts are refused", async () => {
    for (const words of [[], [""], ["x".repeat(WORDS.maxChars + 1)], Array(WORDS.maxWords + 1).fill("a"), [7], "a b"]) {
      expect((await engine({ op: "words", words })).error).toBeString();
    }
    expect((await engine({ op: "words" })).error).toBeString();
    expect((await engine(wordsRequest(["a"], 0))).error).toBeString();
  });
});

/* ---------- sweep ---------- */

describe("sweep", () => {
  const all = async (variant: "correct" | "buggy") => {
    const runs = [];
    for (let from = SWEEP.from; from < SWEEP.from + SWEEP.seeds; from += SWEEP.chunk) runs.push(...(await ok(sweepRequest(variant, from))).runs);
    return runs as SweepRun["runs"];
  };
  test("the page's sweep: the correct code passes every oracle on every seed, with cancels landing", async () => {
    const runs = await all("correct");
    expect(runs).toHaveLength(SWEEP.seeds);
    expect(runs.map((r) => r.seed)).toEqual(runs.map((_, i) => SWEEP.from + i));
    expect(runs.filter((r) => !r.passed)).toEqual([]);
    expect(runs.every((r) => r.leaked === 0 && r.oracles >= 20)).toBe(true);
    expect(runs.reduce((s, r) => s + r.cancels, 0)).toBeGreaterThan(SWEEP.seeds / 4);
    // No two seeds alike, nearly: the trace fingerprints are mostly distinct.
    expect(new Set(runs.map((r) => r.fingerprint)).size).toBeGreaterThan(SWEEP.seeds * 0.9);
  });
  test("the planted bug: a minority of seeds fail, each by obligation_leak with a leaked lease", async () => {
    const runs = await all("buggy");
    const failing = runs.filter((r) => !r.passed);
    expect(failing.length).toBeGreaterThan(0);
    expect(failing.length).toBeLessThan(SWEEP.seeds / 4);
    for (const r of failing) {
      expect(r.failed).toContain("obligation_leak");
      expect(r.leaked).toBeGreaterThan(0);
      expect(r.cancels).toBeGreaterThan(0);
    }
  });
  test("a seed replays: the same fingerprint and verdict alone, in a chunk, or in detail", async () => {
    const chunk: SweepRun = await ok(sweepRequest("buggy", 1, 32));
    const bad = chunk.runs.find((r) => !r.passed)!;
    const alone: SweepRun = await ok(sweepRequest("buggy", bad.seed, 1, true));
    const again = alone.runs[0]!;
    expect(again.fingerprint).toBe(bad.fingerprint);
    expect(again.failed).toEqual(bad.failed);
    expect(again.violations!.find((v) => v.name === "obligation_leak")!.violation).toMatch(/Lease/);
    // Without the bug, the same seed passes.
    expect((await ok(sweepRequest("correct", bad.seed, 1))).runs[0].passed).toBe(true);
  });
  test("bad sweeps are refused", async () => {
    for (const bad of [{ variant: "nope" }, { count: 0 }, { count: 65 }, { from: 0 }, { detail: "yes" }]) {
      expect((await engine({ op: "sweep", ...bad })).error).toBeString();
    }
  });
});

/* ---------- the code the page shows ---------- */

describe("the engine code the page shows", () => {
  test("is the scenario's own code, without the engine's bookkeeping", () => {
    for (const name of ["race", "explore-bug", "explore-fixed", "leak-correct", "leak-leaky", "storm", "storm-work", "hedge", "breaker", "words-dropped", "words-reserved", "sweep-reply"]) {
      const code = snippet(name);
      expect(code.trim().length).toBeGreaterThan(0);
      expect(code).not.toMatch(/site:|ledger|\bact\(|\blog\b|conn_log/);
    }
  });

  test("the actors code is the GenServer's call handler and a client's loop, without the figure's bookkeeping", () => {
    const code = snippet("actors");
    expect(code).not.toMatch(/site:|\blog\b|\bme\.|\brow\b|msg_label/);
    for (const part of ["impl GenServer for LedgerServer", "reply.abort()", "cx.cancel_with(", "reply.send(", "server.call(&cx", "server.cast(&cx", "wait_for("]) {
      expect(code).toContain(part);
    }
    expect(code.split("\n").length).toBeLessThanOrEqual(55);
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
