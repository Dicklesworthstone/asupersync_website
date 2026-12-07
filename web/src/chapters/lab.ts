/** Chapter 4: the lab runtime: schedule search, seeded replay and the oracles. */
import { codebox } from "../code";
import { snippet } from "../engine-code";
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, figure, footItem, section, seg, sized, type Chapter } from "../parts";
import type { ExploreRun, SeedsRun } from "../scenes";
import { EXPLORE_SAY, SEEDS_SAY, cells, interleaving, strips } from "../views";

const chapter: Chapter = {
  id: "lab",
  label: "The lab",
  short: "The lab",
  colour: "#2fd3b0",
  title: "Concurrency bugs, *on replay*.",
  thesis:
    "The lab runtime runs your async code on virtual time with a seeded scheduler. One seed is one schedule, on every run and every machine. An explorer tries the schedules a seed would never reach, and 24 oracles check what the runtime promised after each run.",
  sections: [
    ["explore", "Find the bug, prove the fix"],
    ["seeds", "Same seed, same world"],
    ["oracles", "The oracles"],
  ],
};

export interface LabInput {
  explore: { bug: ExploreRun; fixed: ExploreRun };
  seeds: SeedsRun;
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
    kicker:
      "Three tasks each read a shared counter, yield, and write back one more. The lab's exact explorer runs every order the scheduler could pick, keeps the failing ones with a receipt that replays them, and reports when no order is left untried. Then hold a mutex across the window and search again.",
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
      note: `${EXPLORE_SAY.sweep(run)} Random seeds find a bug like this often; only the exhaustive search can say it is gone. \`ExactScheduleExplorer\` enumerates schedules without merging equivalent ones, so keep these programs small.`,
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
      "Three producers push A, B and C into a shared log, yielding between pushes. Each seed picks a different order, and the same seed always picks the same one. The trace class is the same for every seed: the log is plain shared memory the runtime can't observe, so it sees no dependency between the producers and counts every order as equivalent.",
    body: figure({
      name: "seeds",
      kind: "live",
      todo: "Eight seeds, eight schedules; run them again",
      className: "fig-seeds",
      body: `<div class="sd-head" aria-hidden="true"><span>seed</span><span>the order the pushes landed in</span><span>schedule</span><span>trace class</span></div>
<ol class="sd" data-out="strips">${strips(run)}</ol>
<div class="sd-run"><button type="button" class="btn sm" data-again>Run them again</button><button type="button" class="btn sm" data-next>The next eight seeds</button></div>
${sized({ className: "sd-say", attrs: 'data-out="say" aria-live="polite"' }, SEEDS_SAY.summary(run), [SEEDS_SAY.running, SEEDS_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}`,
      note: "The schedule hash covers every scheduling decision; the trace class is the run's Foata fingerprint, the same for any two orders that differ only in independent steps. A recorded `ForcedSchedule` receipt replays a run step for step on a fresh runtime.",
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
    kicker: `The lab ends each run with a report from its oracles. ${facts.oracles.fed.length} of them are fed from the runtime's own state on every run: leaks, quiescence, the cancel protocol, race drains, finalizers, deadlines, supervision and replies. The other ${facts.oracles.all.length - facts.oracles.fed.length} check what a test feeds them by hand.`,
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
  render: (o: LabInput) => [chapterOpen(chapter), explore(o), seeds(o), oracleWall(), chapterClose].join("\n"),
};
