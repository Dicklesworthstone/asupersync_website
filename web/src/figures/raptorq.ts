/** Lose packets, keep the file: RaptorQ encoding, a seeded loss, and a decode, in the engine. */
import { latest } from "../client/engine";
import { RAPTORQ, raptorqRequest, type RaptorqRun } from "../scenes";
import { RAPTORQ_SAY, symbolGrid } from "../views";
import { $, problem, setHTML, setText, slider } from "./lib";

export default function raptorq(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  // As many cells as the build kept room for (source plus the most repair the slider allows).
  const slots = Number(out("grid").dataset.slots ?? 0);
  let drop = RAPTORQ.drop;
  let repair = RAPTORQ.repair;
  const run = latest<RaptorqRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = RAPTORQ_SAY.running;
    let res;
    try {
      res = await run(raptorqRequest(drop, repair));
    } catch (error) {
      out("say").innerHTML = RAPTORQ_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    setHTML(out("grid"), symbolGrid(r, slots));
    out("grid").setAttribute("aria-label", RAPTORQ_SAY.gridLabel(r));
    out("meter").style.setProperty("--w", (r.rank.rank / r.rank.columns).toFixed(4));
    setText(out("rank"), `${r.rank.rank} / ${r.rank.columns}`);
    out("say").innerHTML = RAPTORQ_SAY.verdict(r);
    root.toggleAttribute("data-failed", !r.recovered);
    root.removeAttribute("data-busy");
  }
  slider(root, "drop", String, (v) => ((drop = v), void go()));
  slider(root, "repair", String, (v) => ((repair = v), void go()));
}
