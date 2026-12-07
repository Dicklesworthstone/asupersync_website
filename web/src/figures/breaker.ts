/** Fail fast, recover on its own: one outage run twice in the engine, without a circuit breaker and with one. */
import { latest } from "../client/engine";
import { BREAKER, breakerRequest, type BreakerRun } from "../scenes";
import { BREAKER_SAY, breakerChart, breakerStats } from "../views";
import { $, problem, setHTML, slider } from "./lib";

export default function breaker(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let outage = BREAKER.outage_ms;
  // One queue per run, so a slider dragged across many values runs each only where it stopped.
  const without = latest<BreakerRun>();
  const withIt = latest<BreakerRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = BREAKER_SAY.running;
    let res;
    try {
      res = await Promise.all([without(breakerRequest(false, outage)), withIt(breakerRequest(true, outage))]);
    } catch (error) {
      out("say").innerHTML = BREAKER_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    const [off, on] = res;
    // Null: a newer pair is out. It draws, and it clears the busy mark.
    if (!off || !on) return;
    const top = Math.max(...off.result.buckets.in_flight, ...on.result.buckets.in_flight);
    setHTML(out("off-chart"), breakerChart(off.result, top));
    setHTML(out("on-chart"), breakerChart(on.result, top));
    setHTML(out("off-stats"), breakerStats(off.result));
    setHTML(out("on-stats"), breakerStats(on.result));
    out("say").innerHTML = BREAKER_SAY.done(off.result, on.result, off.ms + on.ms);
    root.removeAttribute("data-busy");
  }
  slider(
    root,
    "outage",
    (v) => `${(v / 1000).toFixed(1)} s`,
    (v) => {
      outage = v;
      void go();
    },
  );
}
