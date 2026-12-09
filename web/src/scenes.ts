/**
 * The engine's scenarios: what each figure asks the engine for, and the shape of what comes back. Shared by
 * the build (which records each figure's first state), the page and the tests. Times in a response are
 * nanoseconds of the lab runtime's virtual clock; `engine_ms` is wall time spent in the engine.
 */

/* ---------- Shared pieces ---------- */
export interface Oracle {
  name: string;
  passed: boolean;
  violation?: string;
}
export interface Report {
  seed: number;
  steps: number;
  quiescent: boolean;
  now_ns: number;
  trace_len: number;
  trace_fingerprint: string;
  event_hash: string;
  schedule_hash: string;
  oracles_passed: boolean;
  lab_test_passed: boolean;
  oracles: Oracle[];
}
export interface Note {
  t: number;
  task: string;
  code: string;
  detail?: string;
}
export const ms = (ns: number) => ns / 1e6;
/** Virtual time as the page shows it: "120 ms", "1.2 s". */
export function shownTime(ns: number) {
  const m = ns / 1e6;
  if (m >= 1000) return `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 2)} s`;
  return `${Number.isInteger(m) ? m : m.toFixed(1)} ms`;
}
export const passedCount = (r: Report) => r.oracles.filter((o) => o.passed).length;
/** The first 12 hex digits of a hash, as the readouts show it. */
export const short = (hash: string) => hash.slice(0, 12);

/* ---------- The hero and the cancellation chapter: a server whose region is cancelled ---------- */
export type CancelTarget = "request-2" | "server" | "none";
export const TARGETS: [CancelTarget, string][] = [
  ["request-2", "request-2"],
  ["server", "the server"],
  ["none", "nothing"],
];
export const HERO = { target: "server" as CancelTarget, at: 120, seed: 7, min: 10, max: 400, step: 10 };
export const heroRequest = (target: CancelTarget = HERO.target, at = HERO.at, seed = HERO.seed) => ({
  op: "hero",
  seed,
  cancel: target,
  cancel_ms: at,
});
export interface HeroRegion {
  id: string;
  name: string;
  parent: string | null;
  opened: number;
  cancel_requested: number | null;
  close_begin: number | null;
  closed: number | null;
}
export interface HeroTask {
  id: string;
  name: string;
  region: string;
  spawned: number;
  cancel_requested: number | null;
  cancel_kind: string | null;
  completed: number;
  outcome: "ok" | "err" | "cancelled" | "panicked";
}
export interface HeroObligation {
  id: string;
  kind: string;
  task: string;
  reserved: number;
  resolved: number;
  state: "committed" | "aborted" | "leaked";
  reason: string | null;
}
/** A region's finalizer: run by the runtime, masked from cancels, after the region's last task. */
export interface HeroFinalizer {
  id: string;
  region: string;
  name: string;
  start: number;
  end: number;
}
export interface HeroRun {
  regions: HeroRegion[];
  tasks: HeroTask[];
  obligations: HeroObligation[];
  finalizers: HeroFinalizer[];
  notes: Note[];
  report: Report;
  events_count: number;
  engine_ms: number;
}

/* ---------- Races drain their losers ---------- */
export const RACE = { finish: [80, 40, 120], seed: 1 };
export const raceRequest = (finish = RACE.finish, seed = RACE.seed) => ({ op: "race", seed, finish_ms: finish });
export interface RaceBranch {
  name: string;
  task: string;
  finish_ms: number;
  child: { task: string; obligation_state: string };
  cancel_requested: number | null;
  cancel_kind: string | null;
  drained_at: number | null;
}
export interface RaceRun {
  branches: RaceBranch[];
  winner: string;
  winner_done_ns: number;
  returned_ns: number;
  notes: Note[];
  report: Report;
  engine_ms: number;
}

/* ---------- One forgotten line ---------- */
export type LeakVariant = "leaky" | "correct";
export const leakRequest = (variant: LeakVariant) => ({ op: "leak", variant });
export interface LeakRun {
  variant: LeakVariant;
  notes: Note[];
  report: Report & { invariant_violations?: string[] };
  engine_ms: number;
}

/* ---------- Find the bug, then prove the fix ---------- */
export const EXPLORE = { workers: 3, limit: 12, sweep: 32, seed: 1 };
export const exploreRequest = (fixed: boolean, workers = EXPLORE.workers) => ({
  op: "explore",
  workers,
  fixed,
  limit: EXPLORE.limit,
  sweep: EXPLORE.sweep,
  seed: EXPLORE.seed,
});
export interface Action {
  task: string;
  act: "read" | "write" | "lock" | "unlock";
  value?: number;
}
export interface Schedule {
  index: number;
  final: number;
  ok: boolean;
  dispatches: string[];
  enabled_sizes: number[];
  actions: Action[];
  trace_fingerprint: string;
  receipt?: boolean;
  termination?: string;
}
export interface ExploreRun {
  search: string;
  schedules_explored: number;
  completed: number;
  failing: number;
  expected: number;
  schedules: Schedule[];
  replay: { index: number; final: number; reproduced: boolean; same_fingerprint: boolean; receipt_bytes: number; replay_ms: number } | null;
  seed_sweep: { seeds: number; classes: number; failing_seeds: number[]; sweep_ms: number };
  explore_ms: number;
  engine_ms: number;
}

/* ---------- Same seed, same world ---------- */
export const SEEDS = { first: 1, count: 8 };
export const seedsRequest = (first = SEEDS.first, count = SEEDS.count) => ({ op: "seeds", first, count });
export interface SeedRun {
  seed: number;
  order: string[];
  dispatches: string[];
  trace_fingerprint: string;
  schedule_hash: string;
  event_hash: string;
  steps: number;
  lab_test_passed: boolean;
}
export interface SeedsRun {
  runs: SeedRun[];
  distinct_orders: number;
  distinct_schedule_hashes: number;
  distinct_fingerprints: number;
  replay_same_seed: Record<string, boolean | number>;
  replay_from_receipt: { receipt_bytes: number; dispatches: number; quiescent: boolean; same_order: boolean; same_schedule_hash: boolean };
  engine_ms: number;
}

/* ---------- Budgets meet ---------- */
/** The work takes 500 ms; deadlines go past it, so a run can finish inside both. */
export const BUDGET = { outer: 100, inner: 300, work: 500, quota: 0, min: 20, max: 600, step: 10 };
export const budgetRequest = (outer = BUDGET.outer, inner = BUDGET.inner, quota = BUDGET.quota, work = BUDGET.work) => ({
  op: "budget",
  outer_ms: outer,
  inner_ms: inner,
  work_ms: work,
  poll_quota: quota,
});
export interface BudgetRun {
  body: {
    start_ns: number;
    outer_deadline_ns: number;
    inner_deadline_ns: number;
    /** `Budget::meet` of the two regions' budgets: the tighter deadline and poll quota (null where there is none). */
    meet: { deadline_ns: number | null; poll_quota: number | null };
    worker: {
      effective_deadline_ns: number | null;
      effective_poll_quota: number | null;
      polls: number;
      ended_ns: number;
      completed: boolean;
      cancel_kind: string | null;
    };
  };
  notes: Note[];
  report: Report;
  engine_ms: number;
}

/* ---------- Supervision ---------- */
export type Policy = "one_for_one" | "one_for_all";
export const SUPERVISE = { failures: 2, max_restarts: 3, backoff_ms: 50, policy: "one_for_one" as Policy };
export const superviseRequest = (failures = SUPERVISE.failures, policy: Policy = SUPERVISE.policy) => ({
  op: "supervise",
  failures,
  max_restarts: SUPERVISE.max_restarts,
  backoff_ms: SUPERVISE.backoff_ms,
  policy,
});
export interface SuperviseRun {
  body: {
    outcome: string;
    started: number;
    restart_batches: number;
    escalations: number;
    children: { name: string; generation: number; task: string; region: string; outcome: string; completed_ns: number }[];
    /** Every generation of every child, in start order. */
    generations: { name: string; generation: number; task: string; start: number; end: number; outcome: "ok" | "err" | "cancelled" | "panicked" }[];
  };
  notes: Note[];
  report: Report;
  engine_ms: number;
}

/* ---------- RaptorQ ---------- */
export const RAPTORQ = { bytes: 16384, symbol_size: 1024, repair: 8, drop: 6, seed: 42 };
/** The most bytes a page may send as its own payload. */
export const RAPTORQ_MAX_PAYLOAD = 256 * 1024;
/**
 * Without a payload the engine encodes `RAPTORQ.bytes` seeded random bytes. With one (standard base64, padded;
 * at most `RAPTORQ_MAX_PAYLOAD` bytes once decoded) it encodes those bytes instead, and the request asks for
 * them back: `decoded` in the response is the recovered bytes, base64, present only when they were recovered
 * (the engine has checked them against the payload, byte for byte). The same seed and size drop the same symbols
 * either way.
 */
export const raptorqRequest = (drop = RAPTORQ.drop, repair = RAPTORQ.repair, seed = RAPTORQ.seed, payload?: string, symbol_size = RAPTORQ.symbol_size) =>
  payload === undefined
    ? { op: "raptorq", bytes: RAPTORQ.bytes, symbol_size, repair, drop, seed }
    : { op: "raptorq", payload, return_bytes: true, symbol_size, repair, drop, seed };
export interface RaptorqRun {
  /** The payload's length. */
  bytes: number;
  k: number;
  intermediate_l: number;
  repair: number;
  sent: number;
  dropped: number[];
  received: number;
  rank: { rank: number; columns: number; deficit: number };
  recovered: boolean;
  detail: string;
  symbols: { esi: number; source: boolean; dropped: boolean }[];
  /** The recovered bytes, base64: only when the request asked for them (`return_bytes`, which `raptorqRequest` sets with a payload) and they were recovered. */
  decoded?: string;
  encode_ms: number;
  decode_ms: number;
  engine_ms: number;
}
/** The page's RaptorQ figure: a 160 × 120 RGB picture (57,600 bytes) in 960-byte symbols (two rows each, so K = 60). */
export const FOUNTAIN = { width: 160, height: 120, symbol: 960, repair: 20, repairMax: 40, loss: 20, lossMax: 50, seed: 42 };

/* ---------- The storm: a busy server, cancelled mid-storm ---------- */
/**
 * Requests arrive across 320 ms (seeded: mostly uniform, a quarter in three short bursts). The server's listener
 * gives each one it accepts a region of its own, with a handler (a send permit), a database call (a transaction)
 * and, for about a third, an upload (an I/O operation). At `cancel_ms` the server's region is cancelled: the
 * listener stops accepting, every open request's tasks see the cancel, do their cleanup (a 503, a rollback, a note
 * to the peer: real virtual time), abort their obligations and end; each request's region finalizes and closes, and
 * the server closes last. `cancel_ms` is clamped to 0..1000 and echoed as run.
 */
export const STORM = { requests: 96, at: 160, seed: 7, min: 0, max: 600, step: 10 };
export const STORM_COUNTS = [32, 96, 256] as const;
export type StormCancel = "server" | "none";
export const stormRequest = (requests = STORM.requests, cancel: StormCancel = "server", at = STORM.at, seed = STORM.seed) => ({
  op: "storm",
  requests,
  cancel,
  cancel_ms: at,
  seed,
});
/** One request, in arrival order. A request that arrives after the cancel is refused: `accepted` false, no region, no tasks. */
export interface StormRequest {
  arrival: number;
  accepted: boolean;
  /** Its region's lifetime, from the runtime's trace (`close_begin`: the close or the cancel began). */
  opened: number | null;
  cancel_requested: number | null;
  close_begin: number | null;
  closed: number | null;
  /** Indexes into `StormRun.tasks`. */
  tasks: number[];
}
/** One of a request's tasks. Times from the trace; `cleanup_ns` is when its cleanup ended, null if it never saw a cancel. */
export interface StormTask {
  /** Index into `StormRun.requests`. */
  r: number;
  kind: "handler" | "db" | "upload";
  spawned: number;
  cancel_requested: number | null;
  cleanup_ns: number | null;
  completed: number;
  outcome: "ok" | "err" | "cancelled" | "panicked";
}
export interface StormObligation {
  /** Index into `StormRun.requests`. */
  r: number;
  /** Index into `StormRun.tasks`: the task that held it. */
  task: number;
  /** "send_permit" (handler), "transaction" (db) or "io_op" (upload). */
  kind: string;
  reserved: number;
  resolved: number;
  state: "committed" | "aborted" | "leaked";
}
export interface StormRun {
  requests: StormRequest[];
  tasks: StormTask[];
  obligations: StormObligation[];
  /** Each region's finalizer, run after its tasks drained: `r` a request, null the server. */
  finalizers: { r: number | null; start: number; end: number }[];
  server: { opened: number; cancel_requested: number | null; close_begin: number | null; closed: number | null };
  totals: { requests: number; accepted: number; refused: number; tasks: number; ok: number; cancelled: number; obligations: number; committed: number; aborted: number; leaked: number };
  report: Report;
  events_count: number;
  engine_ms: number;
}

/* ---------- Hedged requests: the tail, and the losers drained ---------- */
/**
 * The same requests twice, over the same seeded replica latencies (usually 6–30 ms, `slow_pct` percent of the
 * time 180–600 ms), arriving one per virtual millisecond. Baseline: the primary alone. Hedged: if the primary has
 * not answered within `hedge_ms`, a backup starts; the first answer wins, and the loser is cancelled and drained
 * (its lease aborted, its region closed) before the request returns. `extra_load_pct` is the backups started, as a
 * percentage of requests (two decimals). `report` is the hedged run's.
 */
export const HEDGE = { requests: 800, hedge_ms: 40, slow_pct: 6, seed: 11, min: 5, max: 200, step: 5 };
export const HEDGE_SLOW = [2, 6, 15] as const;
export const hedgeRequest = (hedge_ms = HEDGE.hedge_ms, slow_pct = HEDGE.slow_pct, requests = HEDGE.requests, seed = HEDGE.seed) => ({
  op: "hedge",
  requests,
  hedge_ms,
  slow_pct,
  seed,
});
/** Obligations (here leases, one per call) as the run's trace saw them resolved. */
export interface ObligationCounts {
  committed: number;
  aborted: number;
  leaked: number;
}
export interface HedgeRun {
  requests: number;
  hedge_ms: number;
  slow_pct: number;
  seed: number;
  /** Milliseconds between one request's arrival and the next. */
  arrival_ms: number;
  /** Request i's latency is `latency_ns[i]`; the percentiles are nearest-rank. */
  baseline: { latency_ns: number[]; p50: number; p95: number; p99: number; max: number; obligations: ObligationCounts; oracles_passed: boolean };
  hedged: {
    latency_ns: number[];
    p50: number;
    p95: number;
    p99: number;
    max: number;
    /** Requests whose backup started. */
    hedges: number;
    backup_wins: number;
    /** Hedges whose losing call was cancelled, aborted its lease and had its region closed before the request returned. */
    losers_drained: number;
    extra_load_pct: number;
    obligations: ObligationCounts;
  };
  report: Report;
  engine_ms: number;
}

/* ---------- A circuit breaker through an outage ---------- */
/**
 * Requests at `rps` for `duration_ms`, each a call to a downstream service under a 300 ms timeout (the call runs in a
 * region of its own; on timeout it is cancelled and drained). Healthy, the service answers in 8–25 ms; during the
 * outage it hangs. With `breaker`, each call goes through asupersync's CircuitBreaker: `threshold` failures in a row
 * open it, after `cooldown_ms` one probe goes through (half-open), two good probes close it. `min`/`max`/`step` are
 * the outage slider's, in ms.
 */
// Four seconds and a 250 ms cooldown: from the shortest outage the slider offers to the longest, the breaker
// opens, and closes again once the service is back, inside the run.
export const BREAKER = {
  rps: 120,
  duration_ms: 4000,
  outage_start_ms: 800,
  outage_ms: 1100,
  threshold: 5,
  cooldown_ms: 250,
  seed: 21,
  min: 400,
  max: 2000,
  step: 100,
};
export const breakerRequest = (
  breaker = true,
  outage_ms = BREAKER.outage_ms,
  threshold = BREAKER.threshold,
  cooldown_ms = BREAKER.cooldown_ms,
  rps = BREAKER.rps,
  seed = BREAKER.seed,
) => ({
  op: "breaker",
  rps,
  duration_ms: BREAKER.duration_ms,
  outage_start_ms: BREAKER.outage_start_ms,
  outage_ms,
  threshold,
  cooldown_ms,
  breaker,
  seed,
});
export type BreakerState = "closed" | "open" | "half_open";
export interface BreakerRun {
  /** The request's inputs, echoed. */
  rps: number;
  duration_ms: number;
  outage_start_ms: number;
  outage_ms: number;
  threshold: number;
  cooldown_ms: number;
  breaker: boolean;
  seed: number;
  /**
   * 50 ms buckets, column by column, from 0 to past the last call's end. Offered and rejected count where a call
   * arrives; ok and failed where it ends. `in_flight` is the most calls open with the service at once in the
   * bucket; `p95_ns` the p95 latency of the calls that ended in it (null if none did).
   */
  buckets: {
    t_ns: number[];
    offered: number[];
    ok: number[];
    failed: number[];
    rejected: number[];
    in_flight: number[];
    p95_ns: (number | null)[];
  };
  /** The breaker's state changes, starting closed at 0; empty without a breaker. */
  states: { t: number; state: BreakerState }[];
  /** `time_waiting_on_failures_ns`: the time callers spent in calls that failed, summed. */
  totals: { offered: number; ok: number; failed: number; rejected: number; time_waiting_on_failures_ns: number };
  /** The service's connection leases: committed with an answer, aborted when a timeout cancelled the call. */
  obligations: ObligationCounts;
  timeout_ms: number;
  report: Report;
  engine_ms: number;
}

/* ---------- Actors: a supervised GenServer, its callers, a crash and a restart ---------- */
/**
 * A GenServer, `ledger`, holds a balance. It is the one child of a one-for-one supervisor (asupersync's managed
 * supervisor) that restarts it 20 ms after it fails; each generation starts from a balance of 0. `clients` clients each
 * make `calls` calls, `Deposit(n)` (replied with the new balance) or `Balance`, and now and then cast an `Audit(note)`,
 * with 2–15 ms of seeded thinking before each; the ledger takes 1–4 ms per message. Every call's reply is an obligation
 * the runtime tracks. On the `crash_at`-th call it handles (casts do not count; 0: never), across generations, the
 * handler fails: it aborts that call's reply and cancels its own server, whose loop then aborts the calls still queued
 * (their casts are dropped). Those callers get a call error; so does any call to the stopped server. Each failed call
 * waits for the next generation and goes again. A monitor task watches each generation's server task and receives one
 * DOWN when it ends. When every client is done, the application stops, the last started first: the monitor, then the
 * supervisor with the ledger, each cancelled, drained and closed. A `crash_at` past the calls the ledger handles
 * (more than `clients × calls`) means no crash.
 */
export const ACTORS = { clients: 4, calls: 5, crash_at: 7, seed: 5 };
/** The page's client counts. */
export const ACTOR_CLIENTS = [2, 4, 6] as const;
/** The page's crash points: each is at most 2 × 5 calls, so it crashes (once) at every client count above. */
export const ACTOR_CRASHES: [crash_at: number, label: string][] = [
  [0, "Never"],
  [3, "Early"],
  [7, "Midway"],
  [10, "Late"],
];
export const actorsRequest = (crash_at = ACTORS.crash_at, clients = ACTORS.clients, calls = ACTORS.calls, seed = ACTORS.seed) => ({
  op: "actors",
  clients,
  calls,
  crash_at,
  seed,
});
export type ActorMessageKind = "call" | "cast" | "reply" | "error" | "down" | "restart" | "crash";
/**
 * One arrow of the sequence chart, from lane `from` at `sent` to lane `to` at `handled` (or `sent`, where that is null).
 * A call's reply is a row of its own, `reply` from the ledger back to the caller; a call that failed gets an `error` row
 * instead. Rows are in order of `sent`; within one instant, in the order things happened.
 *
 * - `call` (client → ledger): `handled` when the ledger took it from its mailbox (null: never; aborted unhandled, or
 *   refused by a stopped server), `done` when the client had its answer; `ok` it was a reply. Label "deposit 7", "balance".
 * - `cast` (client → ledger): `handled` as for a call, `done` when the ledger had filed it; `ok` it was handled (a cast
 *   to a ledger that is down is lost). Label "audit: <note>".
 * - `reply` (ledger → client): `sent` when the ledger replied (its reply obligation committed), `handled` when the
 *   client had it. Label "balance 42".
 * - `error` (ledger → client): `sent` when the reply was given up (the obligation aborted: "error: ledger crashed" for
 *   the call the handler failed on, "error: aborted in drain" for one still queued) or, for "error: server stopped", when
 *   the call was refused; `handled` when the client had the error.
 * - `crash` (ledger → ledger): `sent` when the handler failed, `done` when that generation ended. Label "crash: <call>".
 * - `down` (ledger → monitor): `sent` when the server's task ended (from the runtime's trace), `handled` when the
 *   monitor had the DOWN. Label "DOWN: cancelled (user: ledger crashed)".
 * - `restart` (ledger → ledger): `sent` when the failed generation ended, `handled` when the supervisor started the
 *   next (after its backoff), `done` when that one's server was up. Label "restart: generation 2".
 */
export interface ActorMessage {
  kind: ActorMessageKind;
  /** Indexes into `ActorsRun.lanes`. */
  from: number;
  to: number;
  sent: number;
  handled: number | null;
  done: number | null;
  label: string;
  ok: boolean;
  /** The ledger generation it concerns (for a restart, the new one). */
  gen: number;
}
/** One generation of the ledger, as its supervised child saw it: started, server up (init done), ended. */
export interface ActorGeneration {
  gen: number;
  start: number;
  up: number | null;
  end: number;
  /** The child's outcome: "err" it crashed (the supervisor restarts it), "cancelled" stopped at shutdown. */
  outcome: "ok" | "err" | "cancelled" | "panicked";
  /** The server's task, as the runtime names it. */
  task: string | null;
  /** The server's balance when it stopped. */
  balance: number | null;
}
/** A call's reply obligation, from the runtime's trace: reserved by the caller as it calls, resolved by the ledger. */
export interface ActorObligation {
  /** Index into `ActorsRun.messages`: the call it belongs to. */
  call: number;
  reserved: number;
  resolved: number | null;
  state: "committed" | "aborted" | "leaked" | "reserved";
}
export interface ActorsRun {
  /** The request's inputs, echoed, and the supervisor's restart backoff. */
  clients: number;
  calls: number;
  crash_at: number;
  seed: number;
  backoff_ms: number;
  /** "ledger", "client-1" … "client-N", "monitor": the chart's lanes, in display order. */
  lanes: string[];
  messages: ActorMessage[];
  generations: ActorGeneration[];
  obligations: ActorObligation[];
  /**
   * `calls` counts every call made, retries included; `calls_ok` + `calls_failed` = `calls`, and `calls_ok` is always
   * `clients × calls`. `restarts` is the supervisor's own count; `downs` the DOWNs the monitor received.
   * `committed`, `aborted` and `leaked` count the reply obligations (calls refused by a stopped server have none).
   */
  totals: {
    calls: number;
    calls_ok: number;
    calls_failed: number;
    retries: number;
    casts: number;
    replies: number;
    restarts: number;
    downs: number;
    committed: number;
    aborted: number;
    leaked: number;
  };
  report: Report;
  events_count: number;
  engine_ms: number;
}

/* ---------- Every word arrives: a send raced against a timer, dropped or reserved ---------- */
/** The opening of A Tale of Two Cities (Charles Dickens, 1859; in the public domain): the text the figure sends. */
export const TWO_CITIES =
  "It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity, it was the season of Light, it was the season of Darkness, it was the spring of hope, it was the winter of despair, we had everything before us, we had nothing before us, we were all going direct to Heaven, we were all going direct the other way";
/** The engine's limits on a text: how many words, and how long each may be. */
export const WORDS = { tick_ms: 6, read_ms: 4, seed: 11, min: 2, max: 20, maxWords: 240, maxChars: 40 };
/** A text as the words the engine sends: split on white space, each cut to the engine's longest word, at most `maxWords`. */
export const wordsOf = (text: string) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, WORDS.maxWords)
    .map((w) => [...w].slice(0, WORDS.maxChars).join(""));
export const wordsRequest = (words: string[], tick = WORDS.tick_ms, seed = WORDS.seed) => ({
  op: "words",
  words,
  tick_ms: tick,
  read_ms: WORDS.read_ms,
  seed,
});
/** One writer's run. `arrived` and `lost` are [word index, virtual ns]: when the reader took it, or when the tick dropped it. */
export interface WordsLane {
  arrived: [number, number][];
  lost: [number, number][];
  ticks: number;
  in_order: boolean;
  end_ns: number;
  oracles_passed: boolean;
  oracles: number;
}
export interface WordsRun {
  seed: number;
  count: number;
  tick_ms: number;
  read_ms: number;
  capacity: number;
  /** `tx.send(cx, word)` raced against the tick with `Select`, which drops the loser: the select! way. */
  dropped: WordsLane;
  /** `tx.reserve(cx)` raced against the tick the same way, then `permit.send(word)`. */
  reserved: WordsLane;
  engine_ms: number;
}

/* ---------- Every seed, every oracle: a small server under chaos, seed after seed ---------- */
/** Seeds per sweep, and per request to the engine (the page asks in chunks and draws each as it lands). */
export const SWEEP = { seeds: 512, chunk: 64, from: 1 };
export type SweepVariant = "correct" | "buggy";
export const sweepRequest = (variant: SweepVariant, from = SWEEP.from, count = SWEEP.chunk, detail = false) => ({
  op: "sweep",
  variant,
  from,
  count,
  detail,
});
export interface SweepSeed {
  seed: number;
  passed: boolean;
  /** The oracles that failed, by name. */
  failed: string[];
  fingerprint: string;
  /** Requests the chaos task cancelled while they were still open. */
  cancels: number;
  leaked: number;
  steps: number;
  /** How many oracles judged the run. */
  oracles: number;
  /** With `detail`: what each failing oracle said. */
  violations?: { name: string; violation: string }[];
}
export interface SweepRun {
  variant: SweepVariant;
  from: number;
  count: number;
  /** Requests per run, and the chance the chaos task cancels any one of them. */
  requests: number;
  cancel_pct: number;
  runs: SweepSeed[];
  sweep_ms: number;
  engine_ms: number;
}
