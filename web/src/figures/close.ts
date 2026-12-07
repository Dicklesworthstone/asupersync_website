/** Watch a region close: the hero's server on a timeline, for any cancel the visitor picks. */
import { latest } from "../client/engine";
import { CLOSE_SAY, gantt, protocol } from "../gantt";
import { HERO, heroRequest, type CancelTarget, type HeroRun } from "../scenes";
import { $, problem, segmented, setHTML, slider } from "./lib";

export default function close(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let target: CancelTarget = HERO.target;
  let at = HERO.at;
  const run = latest<HeroRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = CLOSE_SAY.running;
    try {
      const res = await run(heroRequest(target, at));
      if (!res) return;
      setHTML(out("gantt"), gantt(res.result));
      setHTML(out("proto"), protocol(res.result));
      out("say").innerHTML = CLOSE_SAY.done(res.result, res.ms);
    } catch (error) {
      out("say").innerHTML = CLOSE_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  segmented(root, "ctarget", (v) => {
    target = v as CancelTarget;
    void go();
  });
  slider(
    root,
    "cat",
    (v) => `${v} ms`,
    (v) => {
      at = v;
      void go();
    },
  );
}
