/** Same seed, same world: eight seeds' schedules, run again on request, or the next eight. */
import { latest } from "../client/engine";
import { SEEDS, seedsRequest, type SeedsRun } from "../scenes";
import { SEEDS_SAY, strips } from "../views";
import { $, problem, setHTML } from "./lib";

export default function seeds(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let first = SEEDS.first;
  const run = latest<SeedsRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = SEEDS_SAY.running;
    try {
      const res = await run(seedsRequest(first));
      if (!res) return;
      setHTML(out("strips"), strips(res.result));
      out("say").innerHTML = SEEDS_SAY.summary(res.result);
    } catch (error) {
      out("say").innerHTML = SEEDS_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  $(root, "[data-again]").addEventListener("click", () => void go());
  $(root, "[data-next]").addEventListener("click", () => {
    first += SEEDS.count;
    void go();
  });
}
