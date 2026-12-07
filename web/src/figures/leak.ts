/** One forgotten line: the same worker with and without its cleanup abort, judged by the lab's oracles. */
import { latest } from "../client/engine";
import { leakRequest, type LeakRun, type LeakVariant } from "../scenes";
import { LEAK_SAY, oracleList } from "../views";
import { $, $$, problem, segmented, setHTML } from "./lib";

export default function leak(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const panels = $$<HTMLElement>(root, ".pair-panel");
  const run = latest<LeakRun>();
  async function go(variant: LeakVariant) {
    for (const p of panels) p.hidden = p.dataset.panel !== variant;
    root.setAttribute("data-busy", "");
    out("say").innerHTML = LEAK_SAY.running;
    try {
      const res = await run(leakRequest(variant));
      if (!res) return;
      setHTML(out("oracles"), oracleList(res.result));
      out("say").innerHTML = LEAK_SAY.verdict(res.result);
      root.dataset.variant = variant;
    } catch (error) {
      out("say").innerHTML = LEAK_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  segmented(root, "variant", (v) => void go(v as LeakVariant));
}
