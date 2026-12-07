/**
 * The region map: the hero's drawing of a cancelled server. The build writes it at the end of the recorded
 * run; the page's script plays a run through it with `frame(run, t)`, which says what every region, task and
 * obligation looks like at virtual time t. Both use the same functions, so the first frame the script draws
 * at the end of a run is exactly what the build wrote.
 */
import type { CancelTarget, HeroObligation, HeroRegion, HeroRun, HeroTask } from "./scenes";
import { short, shownTime } from "./scenes";

/** Upstream's region states (`RegionState`), in order. A cancel adds a flag; it isn't a state of its own. */
export type RegionPhase = "open" | "draining" | "finalizing" | "closed";
export const REGION_WORD: Record<RegionPhase, string> = { open: "Open", draining: "Draining", finalizing: "Finalizing", closed: "Closed" };
export type TaskPhase = "wait" | "run" | "cancel" | "done";
export type OblPhase = "none" | "held" | "committed" | "aborted" | "leaked";

/** Short names for obligation kinds, as the map labels them. */
export const OBLIGATION_WORD: Record<string, string> = {
  send_permit: "permit",
  SendPermit: "permit",
  lease: "lease",
  Lease: "lease",
  transaction: "txn",
  Transaction: "txn",
  io_op: "io",
  IoOp: "io",
  semaphore_permit: "permit",
  SemaphorePermit: "permit",
  ack: "ack",
  Ack: "ack",
};
export const oblWord = (kind: string) => OBLIGATION_WORD[kind] ?? kind.toLowerCase();

/** The run's whole span: from the first spawn to the last region closing. */
export const span = (run: HeroRun) => Math.max(run.report.now_ns, ...run.regions.map((r) => r.closed ?? 0), ...run.tasks.map((t) => t.completed), 1);

export function regionPhase(r: HeroRegion, run: HeroRun, t: number): RegionPhase {
  if (r.closed !== null && t >= r.closed) return "closed";
  if (r.close_begin !== null && t >= r.close_begin) {
    // Finalizing once every task in the region (and below it) has finished but before it closes.
    const done = run.tasks.filter((k) => under(run, k.region, r.id)).every((k) => t >= k.completed);
    return done ? "finalizing" : "draining";
  }
  return "open";
}
/** Whether region `inner` is `outer` or inside it. */
export function under(run: HeroRun, inner: string, outer: string): boolean {
  for (let at: string | null = inner; at; at = run.regions.find((r) => r.id === at)?.parent ?? null) if (at === outer) return true;
  return false;
}
export function taskPhase(k: HeroTask, t: number): TaskPhase {
  if (t < k.spawned) return "wait";
  if (t >= k.completed) return "done";
  if (k.cancel_requested !== null && t >= k.cancel_requested) return "cancel";
  return "run";
}
export function oblPhase(o: HeroObligation, t: number): OblPhase {
  if (t < o.reserved) return "none";
  if (t < o.resolved) return "held";
  return o.state;
}

/** Where a task's lane segments run, as fractions of the run: running, then cancelling. */
export function lane(k: HeroTask, total: number, t: number) {
  const end = Math.min(t, k.completed);
  const f = (x: number) => Math.max(0, Math.min(1, x / total));
  // Never cancelled, or not yet: all of it is running.
  if (k.cancel_requested === null || end < k.cancel_requested)
    return { run: [f(k.spawned), f(Math.max(k.spawned, end))] as const, cancel: [f(end), f(end)] as const };
  return { run: [f(k.spawned), f(k.cancel_requested)] as const, cancel: [f(k.cancel_requested), f(end)] as const };
}

/* ---------- Markup ---------- */
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const seg = (cls: string, [a, b]: readonly [number, number]) =>
  `<i class="${cls}" style="--a:${a.toFixed(4)};--w:${Math.max(0, b - a).toFixed(4)}"></i>`;

function taskRow(run: HeroRun, k: HeroTask, total: number, t: number) {
  const obls = run.obligations.filter((o) => o.task === k.id);
  const l = lane(k, total, t);
  return `<li class="tk" data-task="${k.id}" data-ph="${taskPhase(k, t)}"><i class="tk-dot" aria-hidden="true"></i><span class="tk-name">${esc(k.name)}</span><span class="tk-lane" aria-hidden="true">${seg("tk-run", l.run)}${seg("tk-cxl", l.cancel)}</span>${obls
    .map((o) => `<span class="ob" data-ob="${o.id}" data-st="${oblPhase(o, t)}">${oblWord(o.kind)}</span>`)
    .join("")}</li>`;
}

function regionBox(run: HeroRun, r: HeroRegion, total: number, t: number, depth: number): string {
  const tasks = run.tasks.filter((k) => k.region === r.id);
  const kids = run.regions.filter((x) => x.parent === r.id);
  const phase = regionPhase(r, run, t);
  const cancelled = r.cancel_requested !== null && t >= r.cancel_requested;
  // A server's own tasks go above and below its requests: the first above, the rest below.
  const [lead, ...rest] = depth === 0 ? tasks : [];
  const rows = (ks: HeroTask[]) => (ks.length ? `<ul class="tks">${ks.map((k) => taskRow(run, k, total, t)).join("")}</ul>` : "");
  // "cancelled" is always there, out of sight until the region is; home.css sets it as a tag on the
  // region's top border, out of the header's flow, so a cancel landing never moves or widens anything.
  return `<div class="rg lv${depth}" data-region="${r.id}" data-st="${phase}"${cancelled ? " data-cxl" : ""}><header><span class="rg-name">${esc(r.name)}</span><span class="rg-cxl">cancelled</span><span class="rg-st">${REGION_WORD[phase]}</span></header>${
    depth === 0
      ? `${rows(lead ? [lead] : [])}${kids.length ? `<div class="rg-kids">${kids.map((x) => regionBox(run, x, total, t, depth + 1)).join("")}</div>` : ""}${rows(rest)}`
      : rows(tasks)
  }</div>`;
}

/** The map at virtual time t: the server's region, its requests, every task and obligation. */
export function mapMarkup(run: HeroRun, t = span(run)) {
  const total = span(run);
  const server = run.regions.find((r) => r.name === "server");
  if (!server) throw Error("heromap: the run has no region named server");
  return regionBox(run, server, total, t, 0);
}

/**
 * The hero's four readouts at virtual time t. Each keeps one width all the way through a run (the font is
 * monospaced and the numbers are single digits), so the chips never grow or shrink as it plays: the time is
 * padded to four digits, and the oracle count and the trace hash hold their places with dots until the end.
 */
export function chipValues(run: HeroRun, t: number, done: boolean) {
  const c = counts(run, t);
  const total = run.report.oracles.length;
  const passed = run.report.oracles.filter((o) => o.passed).length;
  return {
    time: `${String(Math.round(t / 1e6)).padStart(4, " ")} ms`,
    obl: `${c.held} held · ${c.committed} ✓ · ${c.aborted} ✕`,
    orc: done ? `${String(passed).padStart(2, " ")} / ${total} passed` : `·· / ${total} passed`,
    fp: done ? short(run.report.event_hash) : "············",
  };
}

/** The hero's timeline: every obligation resolved, each cancel and each close, on one line under the controls. */
export function strip(run: HeroRun) {
  const total = span(run);
  const x = (t: number) => ((t / total) * 300).toFixed(1);
  const marks = [
    ...run.obligations.map((o) => `<circle class="s-${o.state}" cx="${x(o.resolved)}" cy="24" r="3.2"/>`),
    ...run.regions.filter((r) => r.cancel_requested !== null).map((r) => `<line class="s-cancel" x1="${x(r.cancel_requested!)}" x2="${x(r.cancel_requested!)}" y1="6" y2="42"/>`),
    ...run.regions.filter((r) => r.closed !== null && r.parent !== null).map((r) => `<rect class="s-close" x="${(Number(x(r.closed!)) - 3).toFixed(1)}" y="35" width="6" height="6" rx="1.5"/>`),
  ];
  return `<svg viewBox="0 0 300 48" preserveAspectRatio="none" aria-hidden="true"><line class="s-base" x1="0" x2="300" y1="24" y2="24"/>${marks.join("")}<line class="s-at" x1="0" x2="0" y1="0" y2="48" style="transform:translateX(300px)"/></svg>`;
}

/** What the hero's status line can say. The same words are written by the build and by the page. */
export const HERO_SAY = {
  recorded(target: CancelTarget, at: number, run: HeroRun) {
    const server = run.regions.find((r) => r.name === "server")!;
    const oracles = `all ${run.report.oracles.length} oracles passed`;
    return target === "none"
      ? `<b>Recorded when this page was built:</b> nothing cancelled. The server closed at ${shownTime(server.closed ?? 0)} with every obligation committed, and ${oracles}.`
      : `<b>Recorded when this page was built:</b> ${target === "server" ? "the server" : target} cancelled at ${at} ms. It drained, every obligation was resolved, it closed at ${shownTime(
          (run.regions.find((r) => r.name === target) ?? server).closed ?? 0,
        )}, and ${oracles}.`;
  },
  running: "Running it in the lab runtime…",
  fetching: (mb: string) => `Downloading the runtime (${mb} MB) for the first run…`,
  /** `seen`: the earlier run with these inputs whose trace this one matched; `differs`: one it didn't. */
  done(n: number, engineMs: number, virtualNs: number, seen: string | null, differs: string | null = null) {
    const head = `<b>Run ${n} in this tab:</b> ${engineMs < 10 ? engineMs.toFixed(1) : Math.round(engineMs)} ms of real time for ${shownTime(virtualNs)} of virtual time.`;
    if (seen) return `${head} <span class="same">Same trace as ${seen}, bit for bit.</span>`;
    if (differs) return `${head} <span class="diff">A different trace from ${differs}, with the same inputs.</span>`;
    return `${head} A new trace. Run it again: it repeats exactly.`;
  },
  unloaded: (why: string) => `The runtime didn't load: ${esc(why.trim().replace(/[^.!?]$/, "$&."))} Try again; if it keeps failing, reload the page.`,
};

/** What the readouts say at virtual time t. */
export function counts(run: HeroRun, t: number) {
  const states = run.obligations.map((o) => oblPhase(o, t));
  return {
    live: run.tasks.filter((k) => taskPhase(k, t) === "run" || taskPhase(k, t) === "cancel").length,
    held: states.filter((s) => s === "held").length,
    committed: states.filter((s) => s === "committed").length,
    aborted: states.filter((s) => s === "aborted").length,
    leaked: states.filter((s) => s === "leaked").length,
  };
}
