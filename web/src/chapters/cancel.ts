/** Chapter 2: cancellation is a protocol: request, drain, finalize, complete. */
import { codebox } from "../code";
import { snippet } from "../engine-code";
import { cancelKindDocs } from "../facts";
import { CLOSE_SAY, gantt, protocol } from "../gantt";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, range, section, seg, sized, type Chapter } from "../parts";
import { HEDGE, HEDGE_SLOW, HERO, RACE, TARGETS, type HedgeRun, type HeroRun, type RaceRun } from "../scenes";
import { HEDGE_SAY, RACE_SAY, hedgeChart, hedgeStats, raceLanes } from "../views";

const chapter: Chapter = {
  id: "cancel",
  label: "Cancellation",
  short: "Cancellation",
  colour: "#ffb547",
  title: "Cancel is a *protocol*, not a drop.",
  thesis: "Dropping a future stops it mid-step. In asupersync a cancel is a request: the task sees it at its next checkpoint, cleans up what it started, and returns.",
  sections: [
    ["close", "Watch a region close"],
    ["protocol", "The four steps"],
    ["races", "Races drain their losers"],
    ["hedge", "Hedged requests"],
  ],
};

export interface CancelInput {
  run: HeroRun;
  race: RaceRun;
  hedge: HedgeRun;
}

function close(o: CancelInput) {
  const run = o.run;
  return section({
    id: "close",
    eyebrow: "The protocol, live",
    title: "Watch a region *close*.",
    kicker: "Pick what to cancel, and when. Each task gets the request, finishes its cleanup and resolves what it held, and then the region closes.",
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
  // Each kind's doc comment, without the "Cancellation due to" every one of them starts with.
  const said = (doc: string) => doc.replace(/^Cancellation due to (an? |the )?/i, "").replace(/^./, (c) => c.toUpperCase());
  const kinds = cancelKindDocs.map((k) => `<li><code>${k.kind}</code><span>${escape(said(k.doc))}</span></li>`).join("");
  return section({
    id: "protocol",
    eyebrow: "TaskState",
    title: "Request, drain, finalize, *complete*.",
    kicker: `Every cancelled task walks these states in order, exactly once, carrying one of ${cancelKindDocs.length} reasons, so whoever joins it learns why it stopped.`,
    body: `${figure({
      name: "protocol",
      todo: "The states a cancelled task passes through",
      body: `<ol class="states">${states
        .map(([name, cls, what], i) => `<li class="st st-${cls}"><span class="st-n">${i + 1}</span><code>${name}</code><p>${copy(what)}</p></li>`)
        .join("")}</ol>`,
      note: "The lab runtime's `cancellation_protocol` oracle checks these transitions on every run. From `src/record/task.rs` and `src/types/cancel.rs`.",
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
    kicker: "`tokio::select!` drops the losers and leaves whatever they spawned running. Asupersync cancels them, waits for them and their children to drain, and only then returns the winner.",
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
<details class="fold"><summary>The race, as it ran</summary>${codebox({ label: "the race, as it ran", source: snippet("race"), lang: "rust", copy: false })}</details>`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-run"></i>', "Racing", "The branch working toward its answer.")}${footItem('<i class="sw sw-cxl"></i>', "Lost", "Cancelled with `RaceLost`, cleaning up.")}${footItem('<i class="sw sw-plan"></i>', "Cut short", "Where a loser would have finished if it had been left to run.")}${footItem('<i class="sw sw-child"></i>', "Prefetch", "The task each branch spawned; a loser's is cancelled and drained with it.")}</ul>`,
    }),
  });
}

function hedging(o: CancelInput) {
  const run = o.hedge;
  const widest = { ...run, requests: 2000, slow_pct: 15, hedge_ms: 200, hedged: { ...run.hedged, losers_drained: 888 } };
  return section({
    id: "hedge",
    eyebrow: "Tail latency",
    title: "Hedge the *slow tail*.",
    kicker: "When a replica stalls, send a backup and take whichever answers first. The slower call isn't abandoned: it is cancelled and drained, so hedging never leaks work.",
    body: figure({
      name: "hedge",
      kind: "live",
      todo: `${run.requests} requests against replicas that sometimes stall. Choose when to hedge`,
      className: "fig-hedge",
      body: `<div class="hg-ctl">${range("after", "Send a backup after", HEDGE.min, HEDGE.max, HEDGE.step, HEDGE.hedge_ms, `${HEDGE.hedge_ms} ms`)}<div><p class="micro" aria-hidden="true">Slow replica calls</p>${seg(
        "slow",
        "Share of slow replica calls",
        HEDGE_SLOW.map((p) => [String(p), `${p}%`]),
        String(HEDGE.slow_pct),
      )}</div></div>
<div class="hg-grid"><div class="hg-plot" data-out="chart" role="img" aria-label="${HEDGE_SAY.label(run)}">${hedgeChart(run)}</div><dl class="hg-stats" data-out="stats">${hedgeStats(run)}</dl></div>
${sized({ className: "hg-say", attrs: 'data-out="say" aria-live="polite"' }, HEDGE_SAY.done(run, null), [HEDGE_SAY.done(widest, 88.8), HEDGE_SAY.running, HEDGE_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}
<details class="fold"><summary>Each hedged request, as it ran</summary>${codebox({ label: "each request, as it ran", source: snippet("hedge"), lang: "rust", copy: false })}</details>`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-hbase"></i>', "One call", "Every request waits for its replica, however slow.")}${footItem('<i class="sw sw-hours"></i>', "Hedged", "A backup goes out after the delay; the first answer wins.")}${footItem('<i class="sw sw-cxl"></i>', "Hedge delay", "When the backup goes out. The call that loses is cancelled, cleans up and aborts its lease before the request returns.")}</ul>`,
    }),
  });
}

export const cancel = {
  chapter,
  render: (o: CancelInput) => [chapterOpen(chapter), close(o), steps(), races(o), hedging(o), chapterClose].join("\n"),
};
