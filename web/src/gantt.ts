/**
 * A run as a timeline: one row per region and per task, across virtual time. Running work is cyan, work
 * after a cancel request is amber, held obligations are violet and end in a mark for how they were
 * resolved. Written by the build for the recorded run and by the page for each new one, from the same
 * function, so the markup has the same rows every time and the figure keeps its height.
 */
import { lane, oblPhase, span, under } from "./heromap";
import type { HeroRegion, HeroRun } from "./scenes";
import { shownTime } from "./scenes";

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const v = (x: number) => x.toFixed(4);
const bar = (cls: string, a: number, b: number, extra = "") =>
  b > a ? `<i class="${cls}" style="--a:${v(a)};--w:${v(b - a)}"${extra}></i>` : "";

/** Regions in the order the timeline lists them: depth first from the server. */
export function order(run: HeroRun): HeroRegion[] {
  const out: HeroRegion[] = [];
  const visit = (r: HeroRegion) => {
    out.push(r);
    for (const k of run.regions.filter((x) => x.parent === r.id)) visit(k);
  };
  const server = run.regions.find((r) => r.name === "server");
  if (server) visit(server);
  return out;
}

/** Ticks for the time axis: about five, on round numbers of milliseconds. */
export function ticks(total: number) {
  const totalMs = total / 1e6;
  const step = [10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => totalMs / s <= 6) ?? 1000;
  const out: number[] = [];
  for (let t = 0; t <= totalMs + 1e-9; t += step) out.push(t);
  return out.map((t) => ({ at: (t * 1e6) / total, label: `${t}` }));
}

export function gantt(run: HeroRun) {
  const total = span(run);
  const f = (t: number) => Math.max(0, Math.min(1, t / total));
  const rows: string[] = [];
  for (const r of order(run)) {
    const depth = r.name === "server" ? 0 : 1;
    const closing = r.close_begin ?? r.closed ?? total;
    rows.push(
      `<li class="g-reg lv${depth}" data-region="${r.id}"><span class="g-label">${esc(r.name)}</span><span class="g-track">${bar("g-open", f(r.opened), f(closing))}${
        r.close_begin !== null ? bar("g-closing", f(r.close_begin), f(r.closed ?? total)) : ""
      }${(run.finalizers ?? [])
        .filter((z) => z.region === r.id)
        .map((z) => bar("g-fin", f(z.start), f(z.end), ` title="${esc(z.name)}"`))
        .join("")}${r.closed !== null ? `<b class="g-closed" style="--a:${v(f(r.closed))}" title="closed at ${shownTime(r.closed)}"></b>` : ""}</span></li>`,
    );
    for (const k of run.tasks.filter((x) => x.region === r.id)) {
      const l = lane(k, total, total);
      const obls = run.obligations.filter((o) => o.task === k.id);
      rows.push(
        `<li class="g-task" data-task="${k.id}"><span class="g-label">${esc(k.name)}</span><span class="g-track">${bar("g-run", l.run[0], l.run[1])}${bar("g-cxl", l.cancel[0], l.cancel[1])}${obls
          .map((o) => `${bar("g-ob", f(o.reserved), f(o.resolved), ` data-st="${oblPhase(o, total)}"`)}<b class="g-end" data-st="${o.state}" style="--a:${v(f(o.resolved))}"></b>`)
          .join("")}</span></li>`,
      );
    }
  }
  const cancels = run.regions.filter((r) => r.cancel_requested !== null);
  const at = cancels.length ? Math.min(...cancels.map((r) => r.cancel_requested!)) : null;
  return `<div class="g-plot"><ol class="g-rows">${rows.join("")}</ol>${
    at !== null ? `<i class="g-cancel${f(at) > 0.55 ? " flip" : ""}" style="--a:${v(f(at))}"><span>cancel at ${shownTime(at)}</span></i>` : ""
  }<div class="g-axis" aria-hidden="true">${ticks(total)
    .map((x) => `<span style="--a:${v(x.at)}">${x.label}</span>`)
    .join("")}<em>ms</em></div></div>`;
}

/** What the timeline figure says under the plot. */
export const CLOSE_SAY = {
  done(run: HeroRun, engineMs: number | null) {
    const t = run.regions.find((r) => r.cancel_requested !== null);
    const when = engineMs === null ? "Recorded when this page was built" : `Ran in ${engineMs < 10 ? engineMs.toFixed(1) : Math.round(engineMs)} ms`;
    return t
      ? `<b>${when}:</b> ${esc(t.name)} cancelled at ${shownTime(t.cancel_requested!)}, closed at ${shownTime(t.closed ?? 0)}.`
      : `<b>${when}:</b> nothing cancelled; the server closed at ${shownTime(run.regions.find((r) => r.name === "server")?.closed ?? 0)}.`;
  },
  running: "Running in the lab…",
  failed: (why: string) => `The runtime didn't answer: ${esc(why)}`,
};

/** The protocol as it played out for the cancelled region: five rows, the same five every run. */
export function protocol(run: HeroRun) {
  const target = run.regions.find((r) => r.cancel_requested !== null);
  const tasks = target ? run.tasks.filter((k) => k.cancel_requested !== null) : [];
  const aborted = run.obligations.filter((o) => o.state === "aborted").length;
  const committed = run.obligations.filter((o) => o.state === "committed").length;
  const leaked = run.obligations.filter((o) => o.state === "leaked").length;
  const passed = run.report.oracles.filter((o) => o.passed).length;
  const lastDone = tasks.length ? Math.max(...tasks.map((k) => k.completed)) : null;
  const fins = target ? (run.finalizers ?? []).filter((z) => under(run, z.region, target.id)) : [];
  const rows: [string, string, string][] = target
    ? [
        ["Request", shownTime(target.cancel_requested!), `${target.name} and everything under it: ${tasks.length} tasks`],
        ["Drain", lastDone !== null ? shownTime(lastDone) : "—", `each task saw it, resolved what it held and returned: ${aborted} obligations aborted, ${committed} committed`],
        [
          "Finalize",
          fins.length ? shownTime(Math.max(...fins.map((z) => z.end))) : shownTime(target.closed ?? 0),
          fins.length ? `${fins.length} finalizers ran, masked from the cancel: ${[...new Set(fins.map((z) => z.name))].join(", ")}` : "the region's finalizers ran after its last task",
        ],
        ["Close", shownTime(target.closed ?? 0), leaked ? `${leaked} obligations leaked` : "no task, obligation or child region left"],
        ["Check", `${passed}/${run.report.oracles.length}`, run.report.oracles_passed ? "oracles passed, the protocol oracle among them" : "oracles failed"],
      ]
    : [
        ["Request", "—", "nothing was cancelled"],
        ["Drain", "—", "every task finished its own work"],
        ["Finalize", shownTime(run.regions.find((r) => r.name === "server")?.closed ?? 0), "finalizers ran as each region closed"],
        ["Close", shownTime(run.regions.find((r) => r.name === "server")?.closed ?? 0), `${committed} obligations committed, none left open`],
        ["Check", `${passed}/${run.report.oracles.length}`, run.report.oracles_passed ? "oracles passed" : "oracles failed"],
      ];
  return rows.map(([step, when, what]) => `<li><b>${step}</b><span class="num">${when}</span><span>${esc(what)}</span></li>`).join("");
}
