/** Chapter 1: every task belongs to a region, results have four values, and budgets meet. */
import { codebox } from "../code";
import { readmeBlock } from "../facts";
import { chapterClose, chapterOpen, copy, figure, footItem, range, section, sized, type Chapter } from "../parts";
import { BUDGET, shownTime, type BudgetRun } from "../scenes";
import { BUDGET_SAY } from "../views";

const chapter: Chapter = {
  id: "regions",
  label: "Regions",
  short: "Regions",
  colour: "#5b9bff",
  title: "Every task has an *owner*.",
  thesis:
    "Tasks are spawned into regions, and regions nest into a tree. A region closes only when every task in it has finished, its finalizers have run and its obligations are resolved, so nothing outlives the code that started it.",
  sections: [
    ["no-orphans", "No orphans"],
    ["outcome", "Four ways to finish"],
    ["budgets", "Budgets meet"],
  ],
};

export interface RegionsInput {
  budget: BudgetRun;
}

function noOrphans() {
  const tokio = readmeBlock("**tokio:**");
  const ours = readmeBlock("**asupersync:**", { compiles: true });
  return section({
    id: "no-orphans",
    eyebrow: "Structured concurrency",
    title: "Nothing *outlives* its scope.",
    kicker:
      "`tokio::spawn` detaches: the task runs on after the function that started it returns, and nothing waits for it at shutdown. Here a task is spawned through `cx` into the caller's region, and that region can't close until the task is done.",
    body: figure({
      name: "orphans",
      todo: "The same producer and consumer, on tokio and on asupersync",
      className: "fig-twin",
      body: `<div class="twin">${codebox({ label: "tokio", source: tokio, lang: "rust", className: "tk-code" })}${codebox({ label: "asupersync", source: ours, lang: "rust", className: "as-code" })}</div>`,
      foot: `<ul class="fkey">${footItem("1", "Owned", "`cx.spawn` puts the producer in the caller's region. `producer.join(cx)` and the region's close both wait for it.")}${footItem("2", "Two-phase send", "`reserve` claims a slot and can be cancelled safely; `permit.send` commits. A cancel between the two never loses a message.")}${footItem("3", "Explicit context", "Every operation that can wait takes `&cx`, so cancellation, deadlines and capabilities reach it.")}</ul>`,
    }),
  });
}

function outcome() {
  const rungs: [string, string, string, string][] = [
    ["Panicked", "Panicked(payload)", "The task panicked. Caught at the task boundary; the worker keeps running.", "500"],
    ["Cancelled", "Cancelled(reason)", "Stopped by a cancel, with its kind, origin and cause chain.", "499"],
    ["Err", "Err(e)", "The task returned an application error.", "4xx / 5xx"],
    ["Ok", "Ok(value)", "The task finished and returned a value.", "200"],
  ];
  return section({
    id: "outcome",
    eyebrow: "Outcome",
    title: "Four ways *to finish*.",
    kicker:
      "A task ends `Ok`, `Err`, `Cancelled` or `Panicked`, never just \"gone\". The four are ordered by severity, and joins combine results along that order, so the worst thing that happened in a group is what the group reports.",
    layout: "split",
    body: figure({
      name: "outcome",
      todo: "The severity order, worst at the top",
      body: `<ol class="ladder">${rungs
        .map(
          ([name, shape, what, http]) =>
            `<li class="rung r-${name.toLowerCase()}"><code>${shape}</code><span>${copy(what)}</span><b title="What the web layer answers">HTTP ${http}</b></li>`,
        )
        .join("")}</ol>`,
      note: "Joining an `Err` with a `Cancelled` reports `Cancelled`; joining an outcome with itself changes nothing. The web layer answers each with the status on the right. From `src/types/outcome.rs`.",
    }),
  });
}

function budgets(o: RegionsInput) {
  const run = o.budget;
  const w = run.body.worker;
  const t = (ns: number | null) => (ns === null ? "none" : shownTime(ns - run.body.start_ns));
  return section({
    id: "budgets",
    eyebrow: "Budgets",
    title: "The tighter *deadline wins*.",
    kicker:
      "A region can carry a budget: a deadline, a poll quota, a cost quota and a priority. A child's budget meets its parent's, so a task never gets more time than any region above it. The deadline is a timer: it fires when it falls due, not at the next check.",
    body: figure({
      name: "budget",
      kind: "live",
      todo: "Set two nested deadlines; a task inside needs 500 ms",
      className: "fig-budget",
      body: `<div class="bud">
<div class="bud-dials">${range("outer", "Outer region", BUDGET.min, BUDGET.max, BUDGET.step, BUDGET.outer, `${BUDGET.outer} ms`)}${range("inner", "Inner region", BUDGET.min, BUDGET.max, BUDGET.step, BUDGET.inner, `${BUDGET.inner} ms`)}</div>
<div class="bud-track" aria-hidden="true">
<div class="bud-row"><span>outer</span><i class="bud-bar outer" style="--w:${BUDGET.outer / BUDGET.max}"></i></div>
<div class="bud-row"><span>inner</span><i class="bud-bar inner" style="--w:${BUDGET.inner / BUDGET.max}"></i></div>
<div class="bud-row"><span>task</span><i class="bud-bar work" style="--w:${(w.ended_ns - run.body.start_ns) / 1e6 / BUDGET.max}"></i><i class="bud-need" style="--w:${BUDGET.work / BUDGET.max}"></i></div>
</div>
<dl class="bud-out"><div><dt>Effective deadline</dt><dd data-out="eff">${t(w.effective_deadline_ns)}</dd></div><div><dt>Ended</dt><dd data-out="end">${t(w.ended_ns)}</dd></div><div><dt>Polls</dt><dd data-out="polls">${w.polls}</dd></div></dl>
${sized({ className: "bud-say", attrs: 'data-out="say" aria-live="polite"' }, BUDGET_SAY.verdict(run), [
  BUDGET_SAY.verdict({ ...run, body: { ...run.body, worker: { ...w, cancel_kind: "Deadline", ended_ns: run.body.start_ns + 488e6 } } }),
  BUDGET_SAY.verdict({ ...run, body: { ...run.body, worker: { ...w, cancel_kind: null, ended_ns: run.body.start_ns + 500e6 } } }),
  BUDGET_SAY.running,
  BUDGET_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}
</div>`,
      note: "Each run opens an outer and an inner region with `ChildRegionSpec::inherit().with_budget(...)` and gives the task the budget they meet at; the lab runtime advances virtual time to each timer.",
    }),
  });
}

export const regions = {
  chapter,
  render: (o: RegionsInput) => [chapterOpen(chapter), noOrphans(), outcome(), budgets(o), chapterClose].join("\n"),
};
