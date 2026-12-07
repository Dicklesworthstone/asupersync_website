/** Chapter 2: cancellation is a protocol: request, drain, finalize, complete. */
import { codebox } from "../code";
import { snippet } from "../engine-code";
import { cancelKindDocs } from "../facts";
import { CLOSE_SAY, gantt, protocol } from "../gantt";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, range, section, seg, sized, type Chapter } from "../parts";
import { HERO, RACE, TARGETS, type HeroRun, type RaceRun } from "../scenes";
import { RACE_SAY, raceLanes } from "../views";

const chapter: Chapter = {
  id: "cancel",
  label: "Cancellation",
  short: "Cancellation",
  colour: "#ffb547",
  title: "Cancel is a *protocol*, not a drop.",
  thesis:
    "Dropping a future stops it wherever it happened to be. In asupersync a cancel is a request: the task sees it at its next checkpoint, cleans up what it started, and returns. Its region closes once every task has done that and its finalizers have run.",
  sections: [
    ["close", "Watch a region close"],
    ["protocol", "The four steps"],
    ["races", "Races drain their losers"],
  ],
};

export interface CancelInput {
  run: HeroRun;
  race: RaceRun;
}

function close(o: CancelInput) {
  const run = o.run;
  return section({
    id: "close",
    eyebrow: "The protocol, live",
    title: "Watch a region *close*.",
    kicker:
      "The same server as at the top of the page, drawn across time. Pick what to cancel and when; the lab runtime runs it and the timeline shows each task get the request, finish its cleanup and resolve what it held, then the region close.",
    body: figure({
      name: "close",
      kind: "live",
      todo: "Cancel a region at any moment and read the timeline",
      className: "fig-close",
      body: `<div class="close-ctl">${seg("ctarget", "Region to cancel on the timeline", TARGETS, HERO.target)}${range("cat", "Cancel at", HERO.min, HERO.max, HERO.step, HERO.at, `${HERO.at} ms`)}</div>
<div class="close-grid">
<div class="gantt" data-out="gantt">${gantt(run)}</div>
<ol class="proto" data-out="proto">${protocol(run)}</ol>
</div>
${sized({ className: "close-say", attrs: 'data-out="say" aria-live="polite"' }, CLOSE_SAY.done(run, null), [
  CLOSE_SAY.done(run, 88.8),
  CLOSE_SAY.running,
  CLOSE_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-run"></i>', "Running", "The task doing its own work.")}${footItem('<i class="sw sw-cxl"></i>', "After the request", "Cleanup: the task saw the cancel and is finishing what it started.")}${footItem('<i class="sw sw-ob"></i>', "Obligation", "A permit, lease or transaction held until it is committed (✓) or aborted (✕).")}${footItem('<i class="sw sw-close"></i>', "Closing", "The region waits for its tasks, then runs its finalizers.")}${footItem('<i class="sw sw-fin"></i>', "Finalizer", "Cleanup the runtime runs for the region, masked from the cancel and inside a budget.")}</ul>`,
    }),
  });
}

function steps() {
  const states: [string, string, string][] = [
    ["Running", "running", "Doing its own work."],
    ["CancelRequested", "request", "A cancel arrived, with a kind and a cause chain. The task sees it at its next checkpoint: an `.await` on a runtime primitive or `cx.checkpoint()`."],
    ["Cancelling", "drain", "Cleanup. The task finishes what it started, aborts or commits its obligations, and may still await."],
    ["Finalizing", "finalize", "Finalizers run, masked from further cancels and inside a cleanup budget."],
    ["Completed", "done", "The outcome is published: often `Cancelled(reason)`, but a task that finished its value after acknowledging the cancel can still return it."],
  ];
  const kinds = cancelKindDocs.map((k) => `<li><code>${k.kind}</code><span>${escape(k.doc)}</span></li>`).join("");
  return section({
    id: "protocol",
    eyebrow: "TaskState",
    title: "Request, drain, finalize, *complete*.",
    kicker:
      "A cancel moves a task through these states, in this order, once. Asking twice changes nothing; a stronger reason replaces a weaker one. Every reason carries one of eleven kinds, so a joiner learns why its task stopped.",
    body: `${figure({
      name: "protocol",
      todo: "The states a cancelled task passes through",
      body: `<ol class="states">${states
        .map(([name, cls, what], i) => `<li class="st st-${cls}"><span class="st-n">${i + 1}</span><code>${name}</code><p>${copy(what)}</p></li>`)
        .join("")}</ol>`,
      note: "Cancellation is cooperative: a task that never reaches a checkpoint is never forcibly stopped, and it holds up its region's close. The lab runtime's `cancellation_protocol` oracle checks these transitions on every run. From `src/record/task.rs` and `src/types/cancel.rs`.",
    })}
${figure({
  name: "kinds",
  todo: `The ${cancelKindDocs.length} kinds of cancel, from the source`,
  className: "fig-kinds",
  body: `<ul class="kinds">${kinds}</ul>`,
})}`,
  });
}

function races(o: CancelInput) {
  const run = o.race;
  return section({
    id: "races",
    eyebrow: "Combinators",
    title: "A race *drains* its losers.",
    kicker:
      "`tokio::select!` drops the losing futures, and any task they spawned keeps running. Asupersync's race cancels the losers with `RaceLost`, waits for them and for everything they spawned to drain, and only then returns the winner's value. The scoped timeout, quorum, retry and hedge on `Cx` work the same way.",
    body: figure({
      name: "race",
      kind: "live",
      todo: "Three replicas race; each starts a prefetch task. Set how long each takes",
      className: "fig-race",
      body: `<div class="race-dials">${RACE.finish
        .map((ms, i) => range(`r${i}`, `replica-${"abc"[i]}`, 20, 200, 10, ms, `${ms} ms`))
        .join("")}</div>
<div class="race-plot" data-out="lanes">${raceLanes(run)}</div>
${sized({ className: "race-say", attrs: 'data-out="say" aria-live="polite"' }, RACE_SAY.done(run, null), [
  RACE_SAY.done({ ...run, winner: "replica-a", winner_done_ns: 188e6, returned_ns: 288e6 }, 88.8),
  RACE_SAY.running,
  RACE_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}
${codebox({ label: "the race, as it ran", source: snippet("race"), lang: "rust", copy: false })}`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-run"></i>', "Racing", "The branch working toward its answer.")}${footItem('<i class="sw sw-cxl"></i>', "Lost", "Cancelled with `RaceLost`, cleaning up.")}${footItem('<i class="sw sw-plan"></i>', "Cut short", "Where a loser would have finished if it had been left to run.")}${footItem('<i class="sw sw-child"></i>', "Prefetch", "The task each branch spawned; a loser's is cancelled and drained with it.")}</ul>`,
    }),
  });
}

export const cancel = {
  chapter,
  render: (o: CancelInput) => [chapterOpen(chapter), close(o), steps(), races(o), chapterClose].join("\n"),
};
