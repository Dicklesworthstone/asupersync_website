/** A supervised GenServer, its callers and a monitor, crashed when the visitor says, run in the engine. */
import { latest } from "../client/engine";
import { ACTORS, actorsRequest, type ActorsRun } from "../scenes";
import { ACTORS_SAY, actorsChart, actorsLanes, actorsStats } from "../views";
import { $, problem, segmented, setHTML } from "./lib";

export default function actors(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let crash: number = ACTORS.crash_at;
  let clients: number = ACTORS.clients;
  const run = latest<ActorsRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = ACTORS_SAY.running;
    let res;
    try {
      res = await run(actorsRequest(crash, clients));
    } catch (error) {
      out("say").innerHTML = ACTORS_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    const lanes = out("lanes");
    setHTML(lanes, actorsLanes(r));
    lanes.style.setProperty("--rows", String(r.lanes.length));
    setHTML(out("chart"), actorsChart(r));
    out("chart").setAttribute("aria-label", ACTORS_SAY.label(r));
    setHTML(out("stats"), actorsStats(r));
    out("say").innerHTML = ACTORS_SAY.done(r, res.ms);
    root.removeAttribute("data-busy");
  }
  segmented(root, "crash", (v) => {
    crash = Number(v);
    void go();
  });
  segmented(root, "clients", (v) => {
    clients = Number(v);
    void go();
  });
}
