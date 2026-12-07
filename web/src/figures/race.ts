/** A race drains its losers: three replicas, each with a prefetch task, finishing when the visitor says. */
import { latest } from "../client/engine";
import { RACE, raceRequest, type RaceRun } from "../scenes";
import { RACE_SAY, raceLanes } from "../views";
import { $, problem, setHTML, slider } from "./lib";

export default function race(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const finish = [...RACE.finish];
  const run = latest<RaceRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = RACE_SAY.running;
    try {
      const res = await run(raceRequest(finish));
      if (!res) return;
      setHTML(out("lanes"), raceLanes(res.result));
      out("say").innerHTML = RACE_SAY.done(res.result, res.ms);
    } catch (error) {
      out("say").innerHTML = RACE_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  finish.forEach((_, i) =>
    slider(
      root,
      `r${i}`,
      (v) => `${v} ms`,
      (v) => {
        finish[i] = v;
        void go();
      },
    ),
  );
}
