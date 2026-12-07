/** Supervisors that restart: a flaky child under one-for-one or one-for-all, failing as often as asked. */
import { latest } from "../client/engine";
import { SUPERVISE, superviseRequest, type Policy, type SuperviseRun } from "../scenes";
import { SUPERVISE_SAY, generations } from "../views";
import { $, problem, segmented, setHTML } from "./lib";

export default function supervise(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  let policy: Policy = SUPERVISE.policy;
  let failures = SUPERVISE.failures;
  const run = latest<SuperviseRun>();
  async function go() {
    root.setAttribute("data-busy", "");
    out("say").innerHTML = SUPERVISE_SAY.running;
    try {
      const res = await run(superviseRequest(failures, policy));
      if (!res) return;
      setHTML(out("rows"), generations(res.result));
      out("say").innerHTML = SUPERVISE_SAY.done(res.result, res.ms);
    } catch (error) {
      out("say").innerHTML = SUPERVISE_SAY.failed(problem(error));
    } finally {
      root.removeAttribute("data-busy");
    }
  }
  segmented(root, "policy", (v) => {
    policy = v as Policy;
    void go();
  });
  segmented(root, "failures", (v) => {
    failures = Number(v);
    void go();
  });
}
