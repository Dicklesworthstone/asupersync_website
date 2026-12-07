/** Find the bug, then prove the fix: every schedule of a lost update, searched in the lab. */
import { latest } from "../client/engine";
import { exploreRequest, type ExploreRun } from "../scenes";
import { EXPLORE_SAY, cells, interleaving } from "../views";
import { $, $$, problem, segmented, setHTML } from "./lib";

export default function explore(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const panels = $$<HTMLElement>(root, ".pair-panel");
  const run = latest<ExploreRun>();
  async function go(variant: string) {
    for (const p of panels) p.hidden = p.dataset.panel !== variant;
    root.setAttribute("data-busy", "");
    out("summary").innerHTML = EXPLORE_SAY.running;
    try {
      const res = await run(exploreRequest(variant === "fixed"));
      if (!res) return;
      const r = res.result;
      setHTML(out("cells"), cells(r));
      out("cells").setAttribute("aria-label", `Every schedule as a cell: ${r.failing} red, ${r.schedules_explored - r.failing} green`);
      setHTML(out("il"), interleaving(r.schedules.find((s) => !s.ok), r.expected));
      out("summary").innerHTML = EXPLORE_SAY.summary(r);
      out("replay").innerHTML = EXPLORE_SAY.replay(r);
    } catch (error) {
      out("summary").innerHTML = EXPLORE_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  segmented(root, "variant", (v) => void go(v));
}
