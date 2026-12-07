/** Same seed, same world: eight seeds' schedules, run again on request, or the next eight. */
import { latest } from "../client/engine";
import { SEEDS, seedsRequest, type SeedsRun } from "../scenes";
import { SEEDS_SAY, strips } from "../views";
import { $, problem, setHTML } from "./lib";

export default function seeds(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  /** The first seed of the eight on show, and of the eight asked for. */
  let shown = SEEDS.first;
  let first = SEEDS.first;
  const run = latest<SeedsRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = SEEDS_SAY.running;
    const asked = first;
    let res;
    try {
      res = await run(seedsRequest(asked));
    } catch (error) {
      out("say").innerHTML = SEEDS_SAY.failed(problem(error));
      // "The next eight" goes on from the eight on show, not from the ones that failed to come.
      first = shown;
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    shown = asked;
    setHTML(out("strips"), strips(res.result));
    out("say").innerHTML = SEEDS_SAY.summary(res.result);
    root.removeAttribute("data-busy");
  }
  $(root, "[data-again]").addEventListener("click", () => void go());
  $(root, "[data-next]").addEventListener("click", () => {
    first += SEEDS.count;
    void go();
  });
}
