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
export const raptorqRequest = (drop = RAPTORQ.drop, repair = RAPTORQ.repair, seed = RAPTORQ.seed) => ({
  op: "raptorq",
  bytes: RAPTORQ.bytes,
  symbol_size: RAPTORQ.symbol_size,
  repair,
  drop,
  seed,
});
export interface RaptorqRun {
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
  encode_ms: number;
  decode_ms: number;
  engine_ms: number;
}
