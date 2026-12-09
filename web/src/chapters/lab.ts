/** Chapter 4: the lab runtime: schedule search, seeded replay and the oracles. */
import { codebox } from "../code";
import { snippet } from "../engine-code";
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, figure, footItem, section, seg, sized, type Chapter } from "../parts";
import { SWEEP, type ExploreRun, type SeedsRun, type SweepRun } from "../scenes";
import { EXPLORE_SAY, SEEDS_SAY, SWEEP_SAY, cells, interleaving, strips, sweepCells, sweepStats, sweepTally } from "../views";

const chapter: Chapter = {
  id: "lab",
  label: "The lab",
  short: "The lab",
  colour: "#2fd3b0",
  title: "Concurrency bugs, *on replay*.",
  thesis: `Your async code on virtual time with a seeded scheduler: one seed, one schedule, on every machine. An explorer walks every schedule, and ${facts.oracles.all.length} oracles check every run.`,
  sections: [
    ["explore", "Find the bug, prove the fix"],
    ["sweep", "Hundreds of seeds, every oracle"],
    ["seeds", "Same seed, same world"],
    ["oracles", "The oracles"],
  ],
};

export interface LabInput {
  explore: { bug: ExploreRun; fixed: ExploreRun };
  seeds: SeedsRun;
  /** The whole sweep of the correct code, and of the planted bug, chunk by chunk as the page asks for them. */
  sweep: { correct: SweepRun[]; buggy: SweepRun[] };
}

function sweep(o: LabInput) {
  const runs = o.sweep.correct.flatMap((r) => r.runs);
  const bugRuns = o.sweep.buggy.flatMap((r) => r.runs);
  const t = sweepTally(runs);
  const first = o.sweep.correct[0]!;
  const bad = bugRuns.find((r) => !r.passed)!;
  // The line the planted bug takes out, lit when the bug is in.
  const source = snippet("sweep-reply");
  const marks = source.split("\n").map((l) => (l.trim() === "lease.abort(ObligationAbortReason::Cancel);" ? "bug" : undefined));
  if (!marks.includes("bug")) throw Error("lab: the sweep's reply step no longer has the lease abort the planted bug removes");
  return section({
    id: "sweep",
    eyebrow: "Chaos, at scale",
    title: `${SWEEP.seeds} seeds, *every oracle*.`,
    kicker: `A small server: ${first.requests} requests, each holding a lease, then a reply slot too. Every seed draws new timings, the lab holds tasks back at random polls, and a chaos task cancels about ${first.cancel_pct}% of requests mid-flight. Every run ends with ${runs[0]!.oracles} verdicts.`,
    body: figure({
      name: "sweep",
      kind: "live",
      todo: "Sweep the seeds, then plant a bug",
      className: "fig-sweep",
      body: `<div class="sw-ctl">${seg("variant", "Code", [["correct", "Correct cleanup"], ["buggy", "Plant the bug"]], "correct")}<button type="button" class="btn sm" data-again>Sweep again</button></div>
<div class="sw-main">
<div class="sw-grid" data-out="grid" role="img" aria-label="${SWEEP.seeds} seeds, one cell each: green passed every oracle, red failed one">${sweepCells(runs, SWEEP.seeds)}</div>
<dl class="sw-stats" data-out="stats">${sweepStats(t)}</dl>
</div>
${sized({ className: "sw-say", attrs: 'data-out="say" aria-live="polite"' }, SWEEP_SAY.done("correct", t, null), [SWEEP_SAY.done("buggy", sweepTally(bugRuns), 9999), SWEEP_SAY.running(SWEEP.seeds, SWEEP.seeds), SWEEP_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}
<div class="sw-seed">
${sized({ className: "sw-which", attrs: 'data-out="which"' }, SWEEP_SAY.hint, [SWEEP_SAY.seed(bad, "buggy"), SWEEP_SAY.seed(runs[0]!, "correct")])}
${sized({ className: "sw-why", attrs: 'data-out="why"' }, "", [SWEEP_SAY.replayed(bad, true), "Obligation leak: region=RegionId(12:0) leaked=1 at Time(12345678ns) leaks=[ObligationId(12:0) Lease holder=TaskId(12:0) region=RegionId(12:0)]"])}
<div class="sw-btns"><button type="button" class="btn sm" data-next>Next failing seed</button><button type="button" class="btn sm" data-replay>Replay this seed</button></div>
</div>
<details class="fold"><summary>The reply step, as it ran</summary>${codebox({ label: "each request's reply", source, lang: "rust", copy: false, marks })}</details>`,
      note: "Each cell is one `LabRuntime` run with its own seed and the lab's `ChaosConfig`, judged by every oracle. The bug removes one line, the lease abort in the reply step: only seeds that cancel a request mid-reply reach it, and the oracles catch every one.",
    }),
  });
}

function explore(o: LabInput) {
  const run = o.explore.bug;
  const first = run.schedules.find((s) => !s.ok);
  // Room for the larger of the two searches, so switching between them never changes the grid's height.
  const slots = Math.max(o.explore.bug.schedules_explored, o.explore.fixed.schedules_explored);
  return section({
    id: "explore",
    eyebrow: "Schedule search",
    title: "Find the bug, *then prove the fix*.",
    kicker: "Three tasks read a shared counter, yield, and write back one more: a lost update. The explorer runs every schedule, keeps a receipt that replays each failure, then proves the mutex fix.",
    body: figure({
      name: "explore",
      kind: "live",
      todo: "Search every schedule of the bug, then of the fix",
      className: "fig-explore",
      body: `${seg("variant", "Code", [["bug", "The bug"], ["fixed", "The fix"]], "bug")}
<div class="ex-grid">
<div class="ex-code"><div class="pair-panel" data-panel="bug">${codebox({ label: "each task", source: snippet("explore-bug"), lang: "rust", copy: false })}</div><div class="pair-panel" data-panel="fixed" hidden>${codebox({ label: "each task", source: snippet("explore-fixed"), lang: "rust", copy: false })}</div></div>
<div class="ex-out">
<div class="ex-cells" data-out="cells" data-slots="${slots}" role="img" aria-label="${EXPLORE_SAY.cellsLabel(run)}">${cells(run, slots)}</div>
${sized({ className: "ex-say", attrs: 'data-out="summary" aria-live="polite"' }, EXPLORE_SAY.summary(run), [EXPLORE_SAY.summary(o.explore.fixed), EXPLORE_SAY.running, EXPLORE_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}
<p class="micro">The first failing schedule</p>
${sized({ className: "ex-il", wrap: "div", tag: "div", attrs: 'data-out="il"' }, interleaving(first, run.expected), [interleaving(undefined, run.expected)])}
${sized({ className: "ex-replay", attrs: 'data-out="replay"' }, EXPLORE_SAY.replay(run), [EXPLORE_SAY.replay(o.explore.fixed)])}
</div>
</div>`,
      note: `${EXPLORE_SAY.sweep(run)} Seeds find a bug fast; \`ExactScheduleExplorer\` proves the fix by running every schedule there is.`,
    }),
  });
}

function seeds(o: LabInput) {
  const run = o.seeds;
  return section({
    id: "seeds",
    eyebrow: "Deterministic replay",
    title: "Same seed, *same world*.",
    kicker:
      "Three producers push A, B and C into a shared log, yielding between pushes. Each seed picks its own order, and the same seed picks the same order on every run, on every machine.",
    body: figure({
      name: "seeds",
      kind: "live",
      todo: "Eight seeds, eight schedules; run them again",
      className: "fig-seeds",
      body: `<div class="sd-head" aria-hidden="true"><span>seed</span><span>the order the pushes landed in</span><span>schedule</span><span>trace class</span></div>
<ol class="sd" data-out="strips">${strips(run)}</ol>
<div class="sd-run"><button type="button" class="btn sm" data-again>Run them again</button><button type="button" class="btn sm" data-next>The next eight seeds</button></div>
${sized({ className: "sd-say", attrs: 'data-out="say" aria-live="polite"' }, SEEDS_SAY.summary(run), [SEEDS_SAY.running, SEEDS_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}`,
      note: "The schedule hash covers every scheduling decision. The trace class, a Foata fingerprint, matches for any two orders that differ only in independent steps.",
    }),
  });
}

function oracleWall() {
  const fed = new Set(facts.oracles.fed);
  const tiles = facts.oracles.all
    .map((n) => `<li class="${fed.has(n) ? "fed" : "listed"}"><code>${n}</code><span>${escape(facts.oracleText(n).invariant)}</span></li>`)
    .join("");
  return section({
    id: "oracles",
    eyebrow: "Oracles",
    title: `${facts.oracles.all.length} invariants, *checked* after every run.`,
    kicker: "Leaks, quiescence, the cancel protocol, race drains, finalizers, deadlines, supervision: every lab run ends with a verdict from each.",
    body: figure({
      name: "oracles",
      todo: "Every oracle in the registry",
      className: "fig-oracles",
      body: `<ul class="owall">${tiles}</ul>`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-fed"></i>', "Fed every run", `${facts.oracles.fed.length} oracles \`LabRuntime\` hydrates from runtime state.`)}${footItem('<i class="sw sw-listed"></i>', "Fed by hand", "Registered and reported; they pass unless a test feeds them events.")}${footItem("Σ", "Anytime-valid", "Across many seeds, an e-process monitor flags a recurring violation without inflating false alarms.")}</ul>`,
    }),
  });
}

export const lab = {
  chapter,
  render: (o: LabInput) => [chapterOpen(chapter), explore(o), sweep(o), seeds(o), oracleWall(), chapterClose].join("\n"),
};
