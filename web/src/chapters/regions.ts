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
  thesis: "Every task is spawned into a region, and regions nest. A region closes only when everything inside it has finished, so nothing outlives the code that started it.",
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
    kicker: "`tokio::spawn` detaches: the task outlives its caller and nothing waits for it. Here `cx.spawn` puts it in the caller's region, and the region waits.",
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
    kicker: "A task ends `Ok`, `Err`, `Cancelled` or `Panicked`, never just \"gone\", and a join reports the worst outcome in its group.",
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
      note: "From `src/types/outcome.rs`; the web layer answers each with the status on the right.",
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
    kicker: "Deadlines, poll quotas and priorities ride on regions. A child's budget meets its parent's, so no task ever gets more time than a region above it.",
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
      note: "Two nested `ChildRegionSpec::inherit().with_budget(…)` regions, run on virtual time.",
    }),
  });
}

export const regions = {
  chapter,
  render: (o: RegionsInput) => [chapterOpen(chapter), noOrphans(), outcome(), budgets(o), chapterClose].join("\n"),
};
