/**
 * A run as a timeline: one row per region and per task, across virtual time. Running work is cyan, work
 * after a cancel request is amber, held obligations are violet and end in a mark for how they were
 * resolved. Written by the build for the recorded run and by the page for each new one, from the same
 * function, so the markup has the same rows every time and the figure keeps its height.
 */
import type { HeroObligation, HeroRegion, HeroRun, HeroTask } from "./scenes";
import { shownTime } from "./scenes";
import { count } from "./views";

/** The run's whole span: from the first spawn to the last region closing. */
export const span = (run: HeroRun) => Math.max(run.report.now_ns, ...run.regions.map((r) => r.closed ?? 0), ...run.tasks.map((t) => t.completed), 1);
/** Whether region `inner` is `outer` or inside it. */
function under(run: HeroRun, inner: string, outer: string): boolean {
  for (let at: string | null = inner; at; at = run.regions.find((r) => r.id === at)?.parent ?? null) if (at === outer) return true;
  return false;
}
function oblPhase(o: HeroObligation, t: number) {
  if (t < o.reserved) return "none";
  if (t < o.resolved) return "held";
  return o.state;
}
/** Where a task's lane segments run, as fractions of the run: running, then cancelling. */
function lane(k: HeroTask, total: number, t: number) {
  const end = Math.min(t, k.completed);
  const f = (x: number) => Math.max(0, Math.min(1, x / total));
  // Never cancelled, or not yet: all of it is running.
  if (k.cancel_requested === null || end < k.cancel_requested)
    return { run: [f(k.spawned), f(Math.max(k.spawned, end))] as const, cancel: [f(end), f(end)] as const };
  return { run: [f(k.spawned), f(k.cancel_requested)] as const, cancel: [f(k.cancel_requested), f(end)] as const };
}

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
  // A tick within the last tenth would run into the axis's "ms".
  return out.map((t) => ({ at: (t * 1e6) / total, label: `${t}` })).filter((t) => t.at <= 0.9);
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
  const at = cancelled(run)?.cancel_requested ?? null;
  return `<div class="g-plot"><ol class="g-rows">${rows.join("")}</ol>${
    at !== null ? `<i class="g-cancel${f(at) > 0.55 ? " flip" : ""}" style="--a:${v(f(at))}"><span>cancel at ${shownTime(at)}</span></i>` : ""
  }<div class="g-axis" aria-hidden="true">${ticks(total)
    .map((x) => `<span style="--a:${v(x.at)}">${x.label}</span>`)
    .join("")}<em>ms</em></div></div>`;
}

/**
 * The region the cancel was aimed at: the topmost one with a request (its descendants inherit it), or none
 * when nothing was cancelled or the cancel came after the region had already closed.
 */
export function cancelled(run: HeroRun) {
  return run.regions.find((r) => r.cancel_requested !== null && run.regions.find((p) => p.id === r.parent)?.cancel_requested == null);
}

/** What the timeline figure says under the plot. */
export const CLOSE_SAY = {
  done(run: HeroRun, engineMs: number | null) {
    const t = cancelled(run);
    const when = engineMs === null ? "Recorded when this page was built" : `Ran in ${engineMs < 10 ? engineMs.toFixed(1) : Math.round(engineMs)} ms`;
    return t
      ? `<b>${when}:</b> ${esc(t.name)} cancelled at ${shownTime(t.cancel_requested!)}, closed at ${shownTime(t.closed ?? 0)}.`
      : `<b>${when}:</b> nothing cancelled; the server closed at ${shownTime(run.regions.find((r) => r.name === "server")?.closed ?? 0)}.`;
  },
  running: "Running in the lab…",
  failed: (why: string) => `The runtime didn't answer: ${esc(why)}`,
};

/**
 * The protocol as it played out for the cancelled region: five rows, the same five every run, each a line or
 * two (the figure keeps room for two), counting only what the cancel reached: the tasks under the region
 * still running when it came, and the obligations they held then.
 */
export function protocol(run: HeroRun) {
  const target = cancelled(run);
  const passed = run.report.oracles.filter((o) => o.passed).length;
  const check: [string, string, string] = [
    "Check",
    `${passed}/${run.report.oracles.length}`,
    run.report.oracles_passed ? "every oracle passed, the cancel protocol's among them" : `${count(run.report.oracles.length - passed, "oracle")} failed`,
  ];
  const server = run.regions.find((r) => r.name === "server");
  if (!target) {
    const committed = run.obligations.filter((o) => o.state === "committed").length;
    return rows([
      ["Request", "—", "nothing was cancelled, or the cancel came after its region had closed"],
      ["Drain", "—", "every task finished its own work"],
      ["Finalize", shownTime(server?.closed ?? 0), "each region's finalizers ran after its last task"],
      ["Close", shownTime(server?.closed ?? 0), `${count(committed, "obligation")} committed, none left open`],
      check,
    ]);
  }
  const at = target.cancel_requested!;
  const tasks = run.tasks.filter((k) => under(run, k.region, target.id) && k.cancel_requested !== null);
  const held = run.obligations.filter((o) => tasks.some((k) => k.id === o.task) && o.reserved <= at && o.resolved >= at);
  const aborted = held.filter((o) => o.state === "aborted").length;
  const leaked = held.filter((o) => o.state === "leaked").length;
  const fins = (run.finalizers ?? []).filter((z) => under(run, z.region, target.id));
  const drained = tasks.length ? Math.max(...tasks.map((k) => k.completed)) : at;
  return rows([
    ["Request", shownTime(at), `to ${target.name} and every task in it: ${count(tasks.length, "task")} still running`],
    ["Drain", shownTime(drained), `each saw it and resolved what it held: ${aborted} of ${count(held.length, "obligation")} aborted`],
    ["Finalize", shownTime(fins.length ? Math.max(...fins.map((z) => z.end)) : (target.closed ?? 0)), `${count(fins.length, "finalizer")} ran, masked from the cancel`],
    ["Close", shownTime(target.closed ?? 0), leaked ? `${count(leaked, "obligation")} leaked` : "no task, obligation or child region left"],
    check,
  ]);
}
const rows = (list: [string, string, string][]) =>
  list.map(([step, when, what]) => `<li><b>${step}</b><span class="num">${when}</span><span>${esc(what)}</span></li>`).join("");
