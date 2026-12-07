/**
 * What the live figures draw and say, in one module both the build and the page import: the build writes
 * each figure's first state with these functions, and the page's scripts write every later state with the
 * same ones, so a figure's markup has the same shape before and after a run. Nothing here may import from
 * the build's own modules (they read the repository from disk).
 */
import type { BudgetRun, ExploreRun, LeakRun, RaceRun, RaptorqRun, Schedule, SeedsRun, SuperviseRun } from "./scenes";
import { RAPTORQ, short, shownTime } from "./scenes";

export const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const took = (ms: number) => `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
const head = (engineMs: number | null) => (engineMs === null ? "Recorded when this page was built" : `Ran in ${took(engineMs)}`);
const failedSay = (why: string) => `The runtime didn't answer: ${esc(why)}`;

/* ---------- Budgets ---------- */
export const BUDGET_SAY = {
  verdict(run: BudgetRun) {
    const w = run.body.worker;
    if (w.cancel_kind === "PollQuota") return `<b>Cancelled: <code>PollQuota</code></b> after ${w.polls} polls, before any time passed.`;
    if (w.cancel_kind) return `<b>Cancelled: <code>${esc(w.cancel_kind)}</code></b> at ${shownTime(w.ended_ns - run.body.start_ns)}, the moment the tighter deadline fell due.`;
    return `<b>Finished</b> at ${shownTime(w.ended_ns - run.body.start_ns)}, inside both deadlines.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};

/* ---------- A race ---------- */
export const RACE_SAY = {
  done(run: RaceRun, engineMs: number | null) {
    return `<b>${head(engineMs)}:</b> ${esc(run.winner)} won at ${shownTime(run.winner_done_ns)}; the race returned at ${shownTime(run.returned_ns)}, once both losers and their prefetch tasks had drained.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};
/** The race as three lanes: each branch, its child, the cancel, the drain, and when the race returned. */
export function raceLanes(run: RaceRun) {
  const total = Math.max(run.returned_ns, ...run.branches.map((b) => Math.max(b.finish_ms * 1e6, b.drained_at ?? 0))) * 1.08;
  const f = (t: number) => Math.max(0, Math.min(1, t / total)).toFixed(4);
  const lanes = run.branches
    .map((b) => {
      const won = b.name === run.winner;
      const end = won ? run.winner_done_ns : (b.drained_at ?? run.returned_ns);
      const cut = b.cancel_requested ?? end;
      // A loser's own plan, cut short: where it would have finished had it been left to run.
      const plan = won ? "" : `<i class="rc-plan" style="--a:${f(cut)};--w:${f(Math.max(0, b.finish_ms * 1e6 - cut))}"></i>`;
      return `<li class="rc${won ? " won" : ""}"><span class="rc-name">${esc(b.name)}${won ? " <em>won</em>" : ""}</span><span class="rc-track">${plan}<i class="rc-run" style="--a:0;--w:${f(Math.min(cut, end))}"></i>${
        won ? "" : `<i class="rc-cxl" style="--a:${f(cut)};--w:${f(Math.max(0, end - cut))}"></i>`
      }<i class="rc-child" style="--a:0;--w:${f(end)}" data-st="${esc(b.child.obligation_state)}"></i></span></li>`;
    })
    .join("");
  return `<ol class="rcs">${lanes}</ol><i class="rc-ret" style="--a:${f(run.returned_ns)}"><span>race returned</span></i>`;
}

/* ---------- One forgotten line ---------- */
export const LEAK_SAY = {
  verdict(run: LeakRun) {
    const failed = run.report.oracles.filter((o) => !o.passed);
    return failed.length
      ? `<b class="bad">${failed.length} oracles failed:</b> ${failed.map((o) => `<code>${esc(o.name)}</code>`).join(", ")}. The obligation was never resolved, so the region closed with it still open.`
      : `<b class="ok">All ${run.report.oracles.length} oracles passed.</b> The lease was aborted in the cleanup branch, and the region closed quiescent.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};
/** The oracles a run reports, failures first, each with its verdict: the first eight. */
export function oracleList(run: LeakRun) {
  return [...run.report.oracles]
    .sort((a, b) => Number(a.passed) - Number(b.passed))
    .slice(0, 8)
    .map(
      (o) =>
        `<li data-ok="${o.passed}"><span class="or-mark" aria-label="${o.passed ? "passed" : "failed"}"></span><code>${esc(o.name)}</code>${o.violation ? `<span class="or-why">${esc(o.violation)}</span>` : ""}</li>`,
    )
    .join("");
}

/* ---------- Schedule search ---------- */
/** Each schedule as a cell: red where the counter came out wrong, green where it didn't. */
export const cells = (run: ExploreRun & { outcomes?: string }) =>
  [...(run.outcomes ?? "")].map((c, i) => `<i data-i="${i}" class="${c === "F" ? "f" : "p"}"></i>`).join("");
/** One schedule's interleaving: a row per task, a column per step, what each step did. */
export function interleaving(s: Schedule | undefined, expected: number) {
  if (!s) return `<p class="il-none">Every schedule passed, so there is no failing interleaving to show.</p>`;
  const tasks = [...new Set(s.actions.map((a) => a.task))].sort();
  return `<div class="il" style="--cols:${s.actions.length}">${tasks
    .map(
      (t) =>
        `<span class="il-task">${esc(t)}</span>${s.actions
          .map((a) => (a.task === t ? `<span class="il-step il-${a.act}">${a.act}${a.value !== undefined ? ` <b>${a.value}</b>` : ""}</span>` : `<span class="il-gap"></span>`))
          .join("")}`,
    )
    .join("")}</div><p class="il-result ${s.ok ? "ok" : "bad"}">counter ended at <b>${s.final}</b>, expected <b>${expected}</b></p>`;
}
export const EXPLORE_SAY = {
  summary(run: ExploreRun) {
    return run.failing
      ? `<b>${run.failing} of ${run.schedules_explored}</b> schedules lose an update. Search: <code>${esc(run.search)}</code>.`
      : `<b>All ${run.schedules_explored}</b> schedules end at ${run.expected}. Search: <code>${esc(run.search)}</code>, so no schedule was left out.`;
  },
  replay(run: ExploreRun) {
    return run.replay
      ? `The first failure replayed from its ${run.replay.receipt_bytes}-byte receipt: ${run.replay.reproduced ? "same result, same trace" : "it did not reproduce"}.`
      : "With nothing failing, there is nothing to replay.";
  },
  sweep(run: ExploreRun) {
    const s = run.seed_sweep;
    return `${s.failing_seeds.length} of ${s.seeds} random seeds hit the bug too.`;
  },
  running: "Searching every schedule…",
  failed: failedSay,
};

/* ---------- Same seed, same world ---------- */
export const SEEDS_SAY = {
  summary(run: SeedsRun) {
    const first = run.runs[0]!;
    return `<b>${run.runs.length} seeds, ${run.distinct_orders} orders, ${run.distinct_schedule_hashes} schedules, ${run.distinct_fingerprints} trace class.</b> Seed ${first.seed} run twice: ${
      run.replay_same_seed.same_order && run.replay_same_seed.same_schedule_hash ? "identical" : "different"
    }. Replayed from a ${run.replay_from_receipt.receipt_bytes}-byte receipt, with no random numbers at all: ${run.replay_from_receipt.same_order ? "identical" : "different"}.`;
  },
  running: "Running every seed…",
  failed: failedSay,
};
/** One strip per seed: the order the three producers' pushes landed in, and the run's hashes. */
export function strips(run: SeedsRun) {
  return run.runs
    .map(
      (r) =>
        `<li><span class="sd-seed">seed ${r.seed}</span><span class="sd-order">${r.order
          .map((p) => `<i class="p-${esc(p[0]!.toLowerCase())}">${esc(p)}</i>`)
          .join("")}</span><code class="sd-hash" title="schedule hash">${short(r.schedule_hash)}</code><code class="sd-class" title="trace class">${short(r.trace_fingerprint)}</code></li>`,
    )
    .join("");
}

/* ---------- Supervision ---------- */
export const SUPERVISE_SAY = {
  done(run: SuperviseRun, engineMs: number | null) {
    const flaky = run.body.generations.filter((g) => g.name === "flaky");
    const last = flaky.at(-1);
    const fails = flaky.filter((g) => g.outcome === "err").length;
    return `<b>${head(engineMs)}:</b> flaky failed ${fails} time${fails === 1 ? "" : "s"} and ran ${flaky.length} generation${flaky.length === 1 ? "" : "s"}${
      last ? `, the last ending <code>${last.outcome}</code> at ${shownTime(last.end)}` : ""
    }; ${run.body.restart_batches} restart batches in all. The supervisor itself returned <code>${esc(run.body.outcome)}</code>.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};
/** One row per child, one bar per generation, across virtual time. */
export function generations(run: SuperviseRun) {
  const gens = run.body.generations;
  const total = Math.max(...gens.map((g) => g.end), 1) * 1.04;
  const f = (t: number) => Math.max(0, Math.min(1, t / total));
  const names = [...new Set(gens.map((g) => g.name))];
  return names
    .map((name) => {
      const bars = gens
        .filter((g) => g.name === name)
        .map((g) => {
          const tone = g.outcome === "err" ? "fail" : g.outcome === "cancelled" ? "cxl" : "ok";
          return `<i class="gen ${tone}" style="--a:${f(g.start).toFixed(4)};--w:${Math.max(0, f(g.end) - f(g.start)).toFixed(4)}" title="generation ${g.generation}: ${g.outcome}"></i>`;
        })
        .join("");
      return `<li><span class="sv-name">${esc(name)}</span><span class="sv-track">${bars}</span></li>`;
    })
    .join("");
}

/* ---------- RaptorQ ---------- */
export const RAPTORQ_SAY = {
  verdict(run: RaptorqRun) {
    return run.recovered
      ? `<b class="ok">Recovered.</b> ${run.received} of ${run.sent} symbols arrived; the decoder reached full rank (${run.rank.rank} of ${run.rank.columns}) and rebuilt all ${RAPTORQ.bytes / 1024} KiB, byte for byte.`
      : `<b class="bad">Not enough.</b> ${run.received} of ${run.sent} symbols arrived; rank ${run.rank.rank} of ${run.rank.columns}, ${run.rank.deficit} short. The decoder says so instead of guessing: <code>${esc(run.detail.split("{")[0]!.trim())}</code>.`;
  },
  running: "Encoding, dropping and decoding…",
  failed: failedSay,
};
/** Every symbol sent, source then repair, with the lost ones struck out. */
export const symbolGrid = (run: RaptorqRun) =>
  run.symbols.map((s) => `<i class="${s.source ? "src" : "rep"}${s.dropped ? " lost" : ""}" title="ESI ${s.esi}${s.dropped ? ", lost" : ""}"></i>`).join("");
