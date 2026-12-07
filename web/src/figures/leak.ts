/** One forgotten line: the same worker with and without its cleanup abort, judged by the lab's oracles. */
import { latest } from "../client/engine";
import { leakRequest, type LeakRun, type LeakVariant } from "../scenes";
import { LEAK_SAY, oracleList } from "../views";
import { $, $$, problem, segmented, setHTML } from "./lib";

export default function leak(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const panels = $$<HTMLElement>(root, ".pair-panel");
  /** The variant whose code and verdicts are on show: they change together, when a run comes back. */
  let shown: LeakVariant = "correct";
  const run = latest<LeakRun>();
  async function go(variant: LeakVariant) {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = LEAK_SAY.running;
    let res;
    try {
      res = await run(leakRequest(variant));
    } catch (error) {
      out("say").innerHTML = LEAK_SAY.failed(problem(error));
      // The code and verdicts on show are still the last variant's, and the control says so again.
      seg.set(shown);
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    shown = variant;
    for (const p of panels) p.hidden = p.dataset.panel !== variant;
    setHTML(out("oracles"), oracleList(res.result));
    out("say").innerHTML = LEAK_SAY.verdict(res.result);
    root.removeAttribute("data-busy");
  }
  const seg = segmented(root, "variant", (v) => void go(v as LeakVariant));
}
