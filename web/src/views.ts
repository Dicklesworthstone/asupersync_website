/**
 * What the live figures draw and say, in one module both the build and the page import: the build writes
 * each figure's first state with these functions, and the page's scripts write every later state with the
 * same ones, so a figure's markup has the same shape before and after a run. Nothing here may import from
 * the build's own modules (they read the repository from disk).
 */
import type {
  ActorsRun,
  BreakerRun,
  BudgetRun,
  ExploreRun,
  HedgeRun,
  LeakRun,
  RaceRun,
  RaptorqRun,
  Schedule,
  SeedsRun,
  SuperviseRun,
  SweepSeed,
  SweepVariant,
  WordsLane,
  WordsRun,
} from "./scenes";
import { short, shownTime } from "./scenes";

export const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
/** "1 task", "2 tasks". */
export const count = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const took = (ms: number) => `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
const head = (engineMs: number | null) => (engineMs === null ? "Recorded when this page was built" : `Ran in ${took(engineMs)}`);
const failedSay = (why: string) => `The runtime didn't answer: ${esc(why)}`;

/* ---------- Budgets ---------- */
export const BUDGET_SAY = {
  verdict(run: BudgetRun) {
    const w = run.body.worker;
    if (w.cancel_kind === "PollQuota") return `<b>Cancelled: <code>PollQuota</code></b> after ${count(w.polls, "poll")}, before any time passed.`;
    if (w.cancel_kind) return `<b>Cancelled: <code>${esc(w.cancel_kind)}</code></b> at ${shownTime(w.ended_ns - run.body.start_ns)}, the moment the tighter deadline fell due.`;
    return `<b>Finished</b> at ${shownTime(w.ended_ns - run.body.start_ns)}, inside both deadlines.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};

/* ---------- A race ---------- */
export const RACE_SAY = {
  done(run: RaceRun, engineMs: number | null) {
    const cut = run.branches.filter((b) => b.name !== run.winner && b.cancel_requested !== null).length;
    const tail =
      cut === 0
        ? "every other replica had finished on its own by then"
        : `once ${cut === 1 ? "the losing replica" : `the ${cut} losing replicas`} and ${cut === 1 ? "its prefetch task" : "their prefetch tasks"} had been cancelled and drained`;
    return `<b>${head(engineMs)}:</b> ${esc(run.winner)} won at ${shownTime(run.winner_done_ns)}; the race returned at ${shownTime(run.returned_ns)}, ${tail}.`;
  },
  running: "Running in the lab…",
  failed: failedSay,
};
/** The race as three lanes: each branch, its child, the cancel, the drain, and when the race returned. */
export function raceLanes(run: RaceRun) {
  const total = Math.max(run.returned_ns, ...run.branches.map((b) => Math.max(b.finish_ms * 1e6, b.drained_at ?? 0)), 1) * 1.08;
  const at = (t: number) => Math.max(0, Math.min(1, t / total));
  const f = (t: number) => at(t).toFixed(4);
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
  // Past the middle, the label sits on the left of its line, so it never runs off the figure.
  return `<ol class="rcs">${lanes}</ol><i class="rc-ret${at(run.returned_ns) > 0.6 ? " flip" : ""}" style="--a:${f(run.returned_ns)}"><span>race returned</span></i>`;
}

/* ---------- One forgotten line ---------- */
export const LEAK_SAY = {
  verdict(run: LeakRun) {
    const failed = run.report.oracles.filter((o) => !o.passed);
    return failed.length
      ? `<b class="bad">${count(failed.length, "oracle")} failed:</b> ${failed.map((o) => `<code>${esc(o.name)}</code>`).join(", ")}. The obligation was never resolved, so the region closed with it still open.`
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
        `<li data-ok="${o.passed}"><span class="or-mark" role="img" aria-label="${o.passed ? "passed" : "failed"}"></span><code>${esc(o.name)}</code>${o.violation ? `<span class="or-why">${esc(o.violation)}</span>` : ""}</li>`,
    )
    .join("");
}

/* ---------- Schedule search ---------- */
/**
 * Each schedule as a cell: red and struck through where the counter came out wrong, green where it didn't.
 * The grid always holds `slots` cells, the unused ones blank, so it keeps its height from one search to the
 * next.
 */
export function cells(run: ExploreRun & { outcomes?: string }, slots = 0) {
  const outcomes = [...(run.outcomes ?? "")];
  const blanks = Math.max(0, slots - outcomes.length);
  return outcomes.map((c, i) => `<i data-i="${i}" class="${c === "F" ? "f" : "p"}"></i>`).join("") + '<i class="e"></i>'.repeat(blanks);
}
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
    const r = run.replay;
    if (!r) return "With nothing failing, there is nothing to replay.";
    if (!r.reproduced) return `The first failure, replayed from its ${r.receipt_bytes}-byte receipt, did not reproduce.`;
    return `The first failure replayed from its ${r.receipt_bytes}-byte receipt: the same result${r.same_fingerprint ? ", and the same trace" : ", though the trace differed"}.`;
  },
  sweep(run: ExploreRun) {
    const s = run.seed_sweep;
    return `${s.failing_seeds.length} of ${s.seeds} random seeds hit the bug too.`;
  },
  cellsLabel: (run: ExploreRun) => `Every schedule as a cell: ${run.failing} failing, ${run.schedules_explored - run.failing} passing`,
  running: "Searching every schedule…",
  failed: failedSay,
};

/* ---------- Same seed, same world ---------- */
export const SEEDS_SAY = {
  summary(run: SeedsRun) {
    const first = run.runs[0]!;
    return `<b>${count(run.runs.length, "seed")}, ${count(run.distinct_orders, "order")}, ${count(run.distinct_schedule_hashes, "schedule")}, ${count(
      run.distinct_fingerprints,
      "trace class",
      "trace classes",
    )}.</b> Seed ${first.seed} run twice: ${run.replay_same_seed.same_order && run.replay_same_seed.same_schedule_hash ? "identical" : "different"}. Replayed from a ${
      run.replay_from_receipt.receipt_bytes
    }-byte receipt, with no random numbers at all: ${run.replay_from_receipt.same_order && run.replay_from_receipt.same_schedule_hash ? "identical" : "different"}.`;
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
    const restarted = run.body.generations.filter((g) => g.name !== "flaky" && g.outcome === "cancelled").length;
    const story = !last
      ? ""
      : last.outcome === "err"
        ? `; its restart limit ran out, and the supervisor stopped it at ${shownTime(last.end)}`
        : `, the last ending <code>${last.outcome}</code> at ${shownTime(last.end)}`;
    const sibling = restarted ? ` Its sibling was restarted with it ${count(restarted, "time")}.` : " Its sibling ran on untouched.";
    return `<b>${head(engineMs)}:</b> flaky failed ${count(fails, "time")} and ran ${count(flaky.length, "generation")}${story}.${sibling} The supervisor returned <code>${esc(run.body.outcome)}</code>.`;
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

/* ---------- Hedging ---------- */
/** The latency axis: log scale, 2 ms to 1 s. */
const LAT = { min: 2, max: 1000 };
const latX = (ms: number) => Math.max(0, Math.min(1, Math.log(Math.max(ms, LAT.min) / LAT.min) / Math.log(LAT.max / LAT.min)));
const BINS = 48;
function histogram(latencyNs: number[]) {
  const bins = new Array<number>(BINS).fill(0);
  for (const ns of latencyNs) bins[Math.min(BINS - 1, Math.floor(latX(ns / 1e6) * BINS))]!++;
  return bins;
}
const ms0 = (ns: number) => {
  const m = ns / 1e6;
  return m >= 100 ? `${Math.round(m)} ms` : `${+m.toFixed(1)} ms`;
};
/**
 * Every request's latency, without hedging and with it, as two histograms on one log axis (counts on a
 * square-root scale, so the slow tail shows), with each run's p99 and the hedge delay marked.
 */
export function hedgeChart(run: HedgeRun) {
  const a = histogram(run.baseline.latency_ns);
  const b = histogram(run.hedged.latency_ns);
  const top = Math.sqrt(Math.max(1, ...a, ...b));
  const W = 600,
    H = 200;
  const y = (c: number) => (H - 4 - (Math.sqrt(c) / top) * (H - 14)).toFixed(1);
  const step = (bins: number[]) => {
    let d = `M0,${H}`;
    bins.forEach((c, i) => {
      const x0 = ((i / BINS) * W).toFixed(1);
      const x1 = (((i + 1) / BINS) * W).toFixed(1);
      d += ` L${x0},${c ? y(c) : H} L${x1},${c ? y(c) : H}`;
    });
    return `${d} L${W},${H} Z`;
  };
  const mark = (cls: string, ms: number, text: string) => `<i class="hg-mark ${cls}${latX(ms) > 0.62 ? " flip" : ""}" style="--x:${latX(ms).toFixed(4)}"><span>${text}</span></i>`;
  const ticks = [3, 10, 30, 100, 300].map((t) => `<span style="--x:${latX(t).toFixed(4)}">${t}</span>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="hg-base" d="${step(a)}"/><path class="hg-ours" d="${step(b)}"/></svg>${mark("at", run.hedge_ms, `hedge at ${run.hedge_ms} ms`)}${mark("base", run.baseline.p99 / 1e6, `p99 alone ${ms0(run.baseline.p99)}`)}${mark("ours", run.hedged.p99 / 1e6, `p99 hedged ${ms0(run.hedged.p99)}`)}<div class="hg-axis" aria-hidden="true">${ticks}<em>ms</em></div>`;
}
/** The headline numbers beside the chart. */
export function hedgeStats(run: HedgeRun) {
  const cut = Math.round((1 - run.hedged.p99 / run.baseline.p99) * 100);
  return `<div class="hg-big"><dt>p99 latency</dt><dd><s>${ms0(run.baseline.p99)}</s><b>${ms0(run.hedged.p99)}</b></dd><small>${cut > 0 ? `${cut}% lower` : "no change"}</small></div>
<div><dt>Median</dt><dd>${ms0(run.baseline.p50)} → ${ms0(run.hedged.p50)}</dd></div>
<div><dt>Backups sent</dt><dd>${run.hedged.hedges}<small>+${run.hedged.extra_load_pct.toFixed(1)}% load</small></dd></div>
<div><dt>Losers drained</dt><dd>${run.hedged.losers_drained}<small>${run.hedged.obligations.leaked} leaked</small></dd></div>`;
}
export const HEDGE_SAY = {
  done(run: HedgeRun, engineMs: number | null) {
    const leaks = run.report.oracles.find((o) => o.name === "obligation_leak");
    const effect = run.hedged.p99 < run.baseline.p99 ? `cut p99 from ${ms0(run.baseline.p99)} to ${ms0(run.hedged.p99)}` : `left p99 at ${ms0(run.hedged.p99)}`;
    return `<b>${head(engineMs)}:</b> ${run.requests} requests, ${run.slow_pct}% of replica calls slow. A backup after ${run.hedge_ms} ms ${effect}; all ${count(run.hedged.losers_drained, "losing call")} ${run.hedged.losers_drained === 1 ? "was" : "were"} cancelled and drained${leaks?.passed === false ? ", but an obligation leaked" : ", and every obligation was resolved"}.`;
  },
  label: (run: HedgeRun) =>
    `Latency histograms of ${run.requests} requests on a log axis from 2 ms to 1 s, without hedging and with a backup after ${run.hedge_ms} ms: p99 ${ms0(run.baseline.p99)} without, ${ms0(run.hedged.p99)} with.`,
  running: "Running every request in the lab…",
  failed: failedSay,
};

/* ---------- A circuit breaker through an outage ---------- */
const secs = (ns: number) => (ns >= 1e9 ? `${(ns / 1e9).toFixed(1)} s` : `${Math.round(ns / 1e6)} ms`);
/**
 * One run across time: each 50 ms bucket's requests by how they ended (answered, failed after waiting, or
 * turned away at once by an open breaker), the requests in flight as a line on a scale shared by both runs
 * (`flightTop`), the outage shaded, and the breaker's state along the top.
 */
export function breakerChart(run: BreakerRun, flightTop: number) {
  const b = run.buckets;
  const n = b.t_ns.length;
  const W = 600,
    H = 120;
  // The buckets run on past the last arrival to the last call's end.
  const total = Math.max(run.duration_ms * 1e6, (b.t_ns.at(-1) ?? 0) + 50e6);
  const x = (ns: number) => ((ns / total) * W).toFixed(1);
  const top = Math.max(1, ...b.offered.map((o, i) => Math.max(o, b.ok[i]! + b.failed[i]! + b.rejected[i]!)));
  const bw = W / n;
  const bars: string[] = [];
  for (let i = 0; i < n; i++) {
    let y = H;
    for (const [cls, v] of [
      ["bk-ok", b.ok[i]!],
      ["bk-fail", b.failed[i]!],
      ["bk-fast", b.rejected[i]!],
    ] as const) {
      if (!v) continue;
      const h = (v / top) * (H - 8);
      y -= h;
      bars.push(`<rect class="${cls}" x="${(i * bw + 0.6).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 1.2).toFixed(1)}" height="${h.toFixed(1)}"/>`);
    }
  }
  const line = b.in_flight.map((v, i) => `${((i + 0.5) * bw).toFixed(1)},${(H - (v / Math.max(1, flightTop)) * (H - 8)).toFixed(1)}`).join(" L");
  const o0 = run.outage_start_ms * 1e6;
  const o1 = o0 + run.outage_ms * 1e6;
  const band = run.breaker
    ? run.states
        .map((s, i) => {
          const end = run.states[i + 1]?.t ?? total;
          return `<i class="bk-st ${s.state}" style="--a:${(s.t / total).toFixed(4)};--w:${((end - s.t) / total).toFixed(4)}"></i>`;
        })
        .join("")
    : "";
  // Half seconds are marked `h`: a narrow screen keeps only the whole ones.
  const ticks = Array.from({ length: Math.floor(total / 5e8) + 1 }, (_, i) => i * 0.5)
    .map((s) => `<span${Number.isInteger(s) ? "" : ' class="h"'} style="--x:${((s * 1e9) / total).toFixed(4)}">${s} s</span>`)
    .join("");
  return `<div class="bk-band" aria-hidden="true">${band}</div><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><rect class="bk-down" x="${x(o0)}" y="0" width="${(Number(x(o1)) - Number(x(o0))).toFixed(1)}" height="${H}"/>${bars.join("")}<path class="bk-flight" d="M${line}"/></svg><div class="bk-axis" aria-hidden="true">${ticks}</div>`;
}
export function breakerStats(run: BreakerRun) {
  const t = run.totals;
  return `<div><dt>Waited on a dead service</dt><dd class="${run.breaker ? "good" : "bad"}">${secs(t.time_waiting_on_failures_ns)}</dd></div><div><dt>Failed after waiting</dt><dd>${t.failed}</dd></div><div><dt>Turned away at once</dt><dd>${t.rejected}</dd></div>`;
}
export const BREAKER_SAY = {
  done(off: BreakerRun, on: BreakerRun, engineMs: number | null) {
    const opened = on.states.find((s) => s.state === "open");
    const closedAgain = on.states.filter((s) => s.state === "closed").at(-1);
    const back = opened && closedAgain && closedAgain.t > opened.t ? `, and closed again ${secs(closedAgain.t - (on.outage_start_ms + on.outage_ms) * 1e6)} after the service came back` : "";
    return `<b>${head(engineMs)}:</b> a ${secs(on.outage_ms * 1e6)} outage. Without a breaker, callers waited ${secs(off.totals.time_waiting_on_failures_ns)} in all on calls that failed. The breaker ${
      opened ? `opened after ${count(on.threshold, "failure")}` : "never opened"
    }, turned ${count(on.totals.rejected, "request")} away at once${back}; waiting fell to ${secs(on.totals.time_waiting_on_failures_ns)}.`;
  },
  running: "Running both in the lab…",
  failed: failedSay,
};

/* ---------- A GenServer, its callers, a crash and a restart ---------- */
/**
 * A sequence chart across virtual time: one row per lane (the server, each client, the monitor), each message a
 * line from its sender's row when sent to its receiver's row when handled; the server's generations as bars on
 * its row. The SVG stretches to the box; lines keep their width, and a message's ends are round dots drawn as
 * zero-length lines, which stay round however the box is stretched.
 */
export function actorsChart(run: ActorsRun) {
  const W = 1000;
  const lanes = run.lanes.length;
  const H = lanes * 40;
  const total = Math.max(1, ...run.messages.map((m) => m.done ?? m.handled ?? m.sent), ...run.generations.map((g) => g.end ?? 0)) * 1.02;
  const x = (t: number) => ((t / total) * W).toFixed(1);
  const y = (lane: number) => (lane * 40 + 20).toFixed(1);
  const rows = run.lanes.map((_, i) => `<line class="ac-lane" x1="0" x2="${W}" y1="${y(i)}" y2="${y(i)}"/>`).join("");
  const server = run.lanes.indexOf("ledger");
  const gens = run.generations
    .map((g) => `<line class="ac-gen g${g.gen % 2}" x1="${x(g.start)}" x2="${x(g.end ?? total)}" y1="${y(server)}" y2="${y(server)}"/>`)
    .join("");
  const msgs = run.messages
    .map((m) => {
      const end = m.handled ?? m.done ?? m.sent;
      const cls = `ac-m ${m.kind}${m.ok ? "" : " bad"}`;
      // A crash is marked where the generation ended; a restart where the next one started.
      if (m.kind === "crash" || m.kind === "restart") {
        const at = m.kind === "restart" ? (m.handled ?? m.sent) : m.sent;
        return `<line class="${cls} mark" x1="${x(at)}" x2="${x(at)}" y1="${(Number(y(m.from)) - 15).toFixed(1)}" y2="${(Number(y(m.from)) + 15).toFixed(1)}"><title>${esc(m.label)}</title></line>`;
      }
      return `<line class="${cls}" x1="${x(m.sent)}" y1="${y(m.from)}" x2="${x(end)}" y2="${y(m.to)}"><title>${esc(m.label)}</title></line><line class="ac-dot ${m.kind}${m.ok ? "" : " bad"}" x1="${x(end)}" x2="${x(end)}" y1="${y(m.to)}" y2="${y(m.to)}"/>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${rows}${gens}${msgs}</svg>`;
}
/** The lane names, beside the chart's rows. */
export const actorsLanes = (run: ActorsRun) => run.lanes.map((l) => `<li>${esc(l)}</li>`).join("");
export function actorsStats(run: ActorsRun) {
  const t = run.totals;
  return `<div><dt>Calls answered</dt><dd>${t.calls_ok}<small>every one</small></dd></div><div><dt>Caught by the crash</dt><dd>${t.calls_failed}<small>${t.calls_failed ? "each retried" : "no crash"}</small></dd></div><div><dt>Restarts · DOWN</dt><dd>${t.restarts} · ${t.downs}</dd></div><div><dt>Replies owed</dt><dd>${t.committed} ✓ · ${t.aborted} ✕<small>${t.leaked} leaked</small></dd></div>`;
}
export const ACTORS_SAY = {
  done(run: ActorsRun, engineMs: number | null) {
    const t = run.totals;
    const g2 = run.generations[1];
    const crash =
      t.restarts > 0
        ? `The ledger crashed on call ${run.crash_at}: the monitor got a DOWN, the supervisor started a new generation${g2 ? ` at ${shownTime(g2.start)}` : ""}, and the ${count(t.calls_failed, "call")} caught by the crash got an error instead of a hang and ${t.calls_failed === 1 ? "was" : "were"} retried. `
        : "No crash: the first generation answered every call. ";
    return `<b>${head(engineMs)}:</b> ${count(run.clients, "client")}, ${count(t.calls_ok, "call")} and ${count(t.casts, "cast")}. ${crash}Every call was answered in the end; every reply owed was sent or aborted, ${t.leaked === 0 ? "none leaked" : `${t.leaked} leaked`}.`;
  },
  label: (run: ActorsRun) => `A sequence chart of ${run.messages.length} messages between a GenServer, its clients and a monitor, across virtual time.`,
  running: "Running the actors in the lab…",
  failed: failedSay,
};

/* ---------- RaptorQ ---------- */
/** The source symbols lost on the way: the bands missing from what arrived. */
const lostSource = (run: RaptorqRun) => run.dropped.filter((esi) => esi < run.k).length;
export const RAPTORQ_SAY = {
  verdict(run: RaptorqRun) {
    return run.recovered
      ? `<b class="ok">Rebuilt, byte for byte.</b> ${run.sent - run.received} of ${run.sent} packets lost; from the ${run.received} that arrived, the decoder reached full rank (${run.rank.rank} of ${run.rank.columns}) and returned all ${run.bytes.toLocaleString("en-US")} bytes in ${took(run.decode_ms)}.`
      : `<b class="bad">Not enough to rebuild.</b> ${run.received} of ${run.sent} packets arrived: rank ${run.rank.rank} of ${run.rank.columns}, ${run.rank.deficit} short. The decoder says so instead of guessing; send more repair symbols.`;
  },
  inCap: (run: RaptorqRun) => `${run.k - lostSource(run)}/${run.k} source + ${run.received - (run.k - lostSource(run))} repair`,
  outCap: (run: RaptorqRun) => (run.recovered ? "Every byte, as sent" : `${count(lostSource(run), "band")} missing`),
  gridLabel: (run: RaptorqRun) =>
    `${count(run.sent, "symbol")} sent, ${run.k} source and ${run.sent - run.k} repair; ${run.dropped.length} lost on the way`,
  running: "Encoding, dropping and decoding…",
  failed: failedSay,
};
/**
 * Every symbol sent, source then repair, with the lost ones struck out. The grid always holds `slots`
 * cells, the unused ones blank, so more or fewer repair symbols never change its height.
 */
export function symbolGrid(run: RaptorqRun, slots = 0) {
  const blanks = Math.max(0, slots - run.symbols.length);
  return (
    run.symbols.map((s) => `<i class="${s.source ? "src" : "rep"}${s.dropped ? " lost" : ""}" title="ESI ${s.esi}${s.dropped ? ", lost" : ""}"></i>`).join("") +
    '<i class="e"></i>'.repeat(blanks)
  );
}

/* ---------- Every word arrives ---------- */
/**
 * A text as one writer's reader received it: each word a span, marked `got` when it arrived and `lost`
 * when the writer's tick dropped it, with that moment in `data-t` (virtual µs), so the figure can play the
 * run back from the markup alone.
 */
export function wordsText(words: string[], lane: WordsLane) {
  const at = new Map<number, [cls: string, t: number]>();
  for (const [i, t] of lane.arrived) at.set(i, ["got", t]);
  for (const [i, t] of lane.lost) at.set(i, ["lost", t]);
  return words
    .map((w, i) => {
      const [cls, t] = at.get(i) ?? ["got", 0];
      return `<span class="w ${cls}" data-t="${Math.round(t / 1000)}">${esc(w)}</span>`;
    })
    .join(" ");
}
/** A writer's count so far: words arrived and lost, of `total`; `inOrder` once the run is over (null while it plays). */
export function tallyOf(got: number, lost: number, total: number, inOrder: boolean | null) {
  const tail = lost ? `<em class="bad">${lost} lost</em>` : inOrder === null ? "" : `<em class="ok">${inOrder ? "every one, in order" : "every one"}</em>`;
  return `<b>${got}</b><span>of ${total} arrived</span>${tail}`;
}
export const wordsTally = (run: WordsRun, which: "dropped" | "reserved") =>
  tallyOf(run[which].arrived.length, run[which].lost.length, run.count, run[which].in_order);
export const WORDS_SAY = {
  done(run: WordsRun, engineMs: number | null) {
    const d = run.dropped;
    const r = run.reserved;
    const dropped = d.lost.length
      ? `the one-step <code>send</code> lost ${count(d.lost.length, "word")} of ${run.count}, with no error anywhere`
      : `even the one-step <code>send</code> got every word through: the tick never beat the reader`;
    return `<b>${head(engineMs)}:</b> a ${run.tick_ms} ms tick against a reader that stalls now and then. ${
      dropped.charAt(0).toUpperCase() + dropped.slice(1)
    }; reserve-then-send delivered all ${r.arrived.length}${r.in_order ? ", in order" : ""}${r.ticks ? `, through ${count(r.ticks, "tick")}` : ""}.`;
  },
  label: (run: WordsRun) => `${run.dropped.arrived.length} of ${run.count} words arrived with the dropped send, ${run.reserved.arrived.length} with reserve, then send`,
  running: "Sending it through the lab…",
  failed: failedSay,
};

/* ---------- Every seed, every oracle ---------- */
/** The grid: one cell per seed, `ok` or `bad` once its run is back (`slots` cells in all, so the grid never changes size). */
export function sweepCells(runs: (SweepSeed | undefined)[], slots: number) {
  let html = "";
  for (let i = 0; i < slots; i++) {
    const r = runs[i];
    html += `<i${r ? ` class="${r.passed ? "ok" : "bad"}"` : ""}></i>`;
  }
  return html;
}
export interface SweepTally {
  seeds: number;
  checks: number;
  failing: number;
  cancels: number;
}
export function sweepTally(runs: SweepSeed[]): SweepTally {
  let checks = 0;
  let failing = 0;
  let cancels = 0;
  for (const r of runs) {
    checks += r.oracles;
    if (!r.passed) failing++;
    cancels += r.cancels;
  }
  return { seeds: runs.length, checks, failing, cancels };
}
export function sweepStats(t: SweepTally) {
  const n = (k: number) => k.toLocaleString("en-US");
  return `<div><dt>Seeds run</dt><dd>${n(t.seeds)}</dd></div><div><dt>Oracle verdicts</dt><dd>${n(t.checks)}</dd></div><div><dt>Requests cancelled</dt><dd>${n(t.cancels)}</dd></div><div class="${t.failing ? "bad" : "ok"}"><dt>Seeds failing</dt><dd>${n(t.failing)}</dd></div>`;
}
export const SWEEP_SAY = {
  done(variant: SweepVariant, t: SweepTally, engineMs: number | null) {
    const when = engineMs === null ? "Recorded when this page was built" : `Ran in ${engineMs < 1000 ? `${Math.round(engineMs)} ms` : `${(engineMs / 1000).toFixed(1)} s`}`;
    const checks = t.checks.toLocaleString("en-US");
    return variant === "correct"
      ? `<b>${when}:</b> ${t.seeds} seeds, ${checks} oracle verdicts, <b class="ok">every one a pass</b>. The chaos task cancelled ${t.cancels} requests mid-flight, and every lease and reply slot was given back.`
      : `<b>${when}:</b> the planted bug fails <b class="bad">${t.failing} of ${t.seeds} seeds</b>, each named by the oracle that caught it. Pick a red cell: its seed replays the same failure.`;
  },
  running: (k: number, of: number) => `Sweeping in the lab… ${k} of ${of} seeds`,
  seed(r: SweepSeed, variant: SweepVariant) {
    const verdict = r.passed
      ? `<b class="ok">all ${r.oracles} oracles passed</b>`
      : `<b class="bad">${r.failed.map((n) => `<code>${esc(n)}</code>`).join(", ")} failed</b>`;
    return `<b>Seed ${r.seed}</b> · ${verdict} · ${count(r.cancels, "request")} cancelled · ${variant === "buggy" ? "with the bug" : "correct"} · trace <code>${short(r.fingerprint)}</code>`;
  },
  replayed: (r: SweepSeed, same: boolean) =>
    same
      ? `Replayed seed ${r.seed} from scratch: the same trace, <code>${short(r.fingerprint)}</code>, and the same verdict.`
      : `Replayed seed ${r.seed}: the trace came back different.`,
  hint: "Pick any cell to see its seed.",
  failed: failedSay,
};
