/** The tighter deadline wins: two nested regions' deadlines, and a task that needs 500 ms. */
import { latest } from "../client/engine";
import { BUDGET, budgetRequest, shownTime, type BudgetRun } from "../scenes";
import { BUDGET_SAY } from "../views";
import { $, problem, setText, slider } from "./lib";

export default function budget(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const bar = (cls: string) => $(root, `.bud-bar.${cls}`);
  let outer = BUDGET.outer;
  let inner = BUDGET.inner;
  const run = latest<BudgetRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = BUDGET_SAY.running;
    try {
      const res = await run(budgetRequest(outer, inner));
      if (!res) return;
      const b = res.result.body;
      const w = b.worker;
      const t = (ns: number | null) => (ns === null ? "none" : shownTime(ns - b.start_ns));
      setText(out("eff"), t(w.effective_deadline_ns));
      setText(out("end"), t(w.ended_ns));
      setText(out("polls"), String(w.polls));
      bar("work").style.setProperty("--w", ((w.ended_ns - b.start_ns) / 1e6 / BUDGET.max).toFixed(4));
      out("say").innerHTML = BUDGET_SAY.verdict(res.result);
    } catch (error) {
      out("say").innerHTML = BUDGET_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  const live = (cls: string) => (v: number) => bar(cls).style.setProperty("--w", (v / BUDGET.max).toFixed(4));
  slider(root, "outer", (v) => `${v} ms`, (v) => ((outer = v), void go()), live("outer"));
  slider(root, "inner", (v) => `${v} ms`, (v) => ((inner = v), void go()), live("inner"));
}
