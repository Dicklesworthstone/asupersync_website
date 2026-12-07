/** Find the bug, then prove the fix: every schedule of a lost update, searched in the lab. */
import { latest } from "../client/engine";
import { exploreRequest, type ExploreRun } from "../scenes";
import { EXPLORE_SAY, cells, interleaving } from "../views";
import { $, $$, problem, segmented, setHTML } from "./lib";

export default function explore(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const panels = $$<HTMLElement>(root, ".pair-panel");
  // As many cells as the build kept room for: every run draws that many, the unused ones blank.
  const slots = Number(out("cells").dataset.slots ?? 0);
  /** The variant whose code and results are on show: they change together, when a run comes back. */
  let shown = "bug";
  const run = latest<ExploreRun>();
  async function go(variant: string) {
    root.setAttribute("data-busy", "");
    out("summary").innerHTML = EXPLORE_SAY.running;
    let res;
    try {
      res = await run(exploreRequest(variant === "fixed"));
    } catch (error) {
      out("summary").innerHTML = EXPLORE_SAY.failed(problem(error));
      seg.set(shown);
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    shown = variant;
    for (const p of panels) p.hidden = p.dataset.panel !== variant;
    setHTML(out("cells"), cells(r, slots));
    out("cells").setAttribute("aria-label", EXPLORE_SAY.cellsLabel(r));
    setHTML(out("il"), interleaving(r.schedules.find((s) => !s.ok), r.expected));
    out("summary").innerHTML = EXPLORE_SAY.summary(r);
    out("replay").innerHTML = EXPLORE_SAY.replay(r);
    root.removeAttribute("data-busy");
  }
  const seg = segmented(root, "variant", (v) => void go(v));
}
