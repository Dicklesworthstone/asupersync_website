/** Hedge the slow tail: the same requests with and without a backup call, every loser drained, in the engine. */
import { latest } from "../client/engine";
import { HEDGE, hedgeRequest, type HedgeRun } from "../scenes";
import { HEDGE_SAY, hedgeChart, hedgeStats } from "../views";
import { $, problem, segmented, setHTML, slider } from "./lib";

export default function hedge(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let after = HEDGE.hedge_ms;
  let slow: number = HEDGE.slow_pct;
  const run = latest<HedgeRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = HEDGE_SAY.running;
    let res;
    try {
      res = await run(hedgeRequest(after, slow));
    } catch (error) {
      out("say").innerHTML = HEDGE_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    setHTML(out("chart"), hedgeChart(r));
    out("chart").setAttribute("aria-label", HEDGE_SAY.label(r));
    setHTML(out("stats"), hedgeStats(r));
    out("say").innerHTML = HEDGE_SAY.done(r, res.ms);
    root.removeAttribute("data-busy");
  }
  slider(
    root,
    "after",
    (v) => `${v} ms`,
    (v) => {
      after = v;
      void go();
    },
  );
  segmented(root, "slow", (v) => {
    slow = Number(v);
    void go();
  });
}
