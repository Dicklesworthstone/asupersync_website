/**
 * The hero: a busy server, cancelled. Requests arrive, each in a region of its own with two or three tasks
 * holding obligations; then the server's region is cancelled and everything in it drains, finalizes and
 * closes. The page draws a run on a canvas (figures/hero.ts); this module holds what the build and the page
 * share: where each request sits, what everything looks like at virtual time t, how a run's virtual time
 * maps onto the seconds it plays for, and the words under it.
 */
import { short, shownTime, type StormRequest, type StormRun, type StormTask } from "./scenes";

/* ---------- Where things sit ---------- */
/** A request's bubble, in a unit square: centre and radius. */
export interface Bubble {
  x: number;
  y: number;
  r: number;
}
/** The server's ring, in the same unit square. */
export const RING = { x: 0.5, y: 0.5, r: 0.44 };
/**
 * The requests in a sunflower (Vogel's spiral), in the order they arrived: the first at the centre, each next
 * one a golden angle further round and a little further out, so the server fills from the middle as the run
 * goes on. The spacing scales with the count, so 32 or 400 bubbles fill the same ring without touching.
 */
export function layout(n: number): Bubble[] {
  const inner = RING.r - 0.022;
  const c = inner / (Math.sqrt(Math.max(n, 1)) + 0.9);
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i) => {
    const rad = c * Math.sqrt(i + 0.5);
    const a = i * golden - Math.PI / 2;
    return { x: RING.x + rad * Math.cos(a), y: RING.y + rad * Math.sin(a), r: c * 0.8 };
  });
}

/* ---------- What everything looks like at virtual time t ---------- */
/** Upstream's region states (`RegionState`), and two of the page's own: not here yet, and turned away. */
export type Phase = "unborn" | "refused" | "open" | "draining" | "finalizing" | "closed";
export const PHASE_WORD: Record<Phase, string> = {
  unborn: "",
  refused: "Refused",
  open: "Open",
  draining: "Draining",
  finalizing: "Finalizing",
  closed: "Closed",
};
type Span = { opened: number | null; cancel_requested: number | null; close_begin: number | null; closed: number | null };

/** A region's phase. `done` says whether every task in it has finished by t. */
export function phase(r: Span, t: number, done: boolean): Phase {
  if (r.opened === null || t < r.opened) return "unborn";
  if (r.closed !== null && t >= r.closed) return "closed";
  if (r.close_begin !== null && t >= r.close_begin) return done ? "finalizing" : "draining";
  if (r.cancel_requested !== null && t >= r.cancel_requested) return "draining";
  return "open";
}
export function requestPhase(q: StormRequest, run: StormRun, t: number): Phase {
  if (!q.accepted) return t >= q.arrival ? "refused" : "unborn";
  return phase(q, t, q.tasks.every((i) => t >= run.tasks[i]!.completed));
}
export type TaskPhase = "wait" | "run" | "cleanup" | "ok" | "cancelled";
export function taskPhase(k: StormTask, t: number): TaskPhase {
  if (t < k.spawned) return "wait";
  if (t >= k.completed) return k.outcome === "ok" ? "ok" : "cancelled";
  if (k.cancel_requested !== null && t >= k.cancel_requested) return "cleanup";
  return "run";
}

/** The readouts' counts at virtual time t. */
export function counts(run: StormRun, t: number) {
  let live = 0;
  for (const k of run.tasks) if (t >= k.spawned && t < k.completed) live++;
  let held = 0,
    committed = 0,
    aborted = 0,
    leaked = 0;
  for (const o of run.obligations) {
    if (t < o.reserved) continue;
    if (t < o.resolved) held++;
    else if (o.state === "committed") committed++;
    else if (o.state === "aborted") aborted++;
    else leaked++;
  }
  return { live, held, committed, aborted, leaked };
}

/* ---------- The picture ---------- */
/**
 * A frame as batches of circles, each batch one fill and one stroke: the canvas draws a batch as one path, and
 * the build writes it as SVG, so the picture the page opens on and the one it animates are the same drawing.
 * Coordinates are in the unit square; line widths are in pixels of a 720 px picture and scale with it.
 */
export interface Batch {
  fill?: string;
  stroke?: string;
  width?: number;
  circles: [x: number, y: number, r: number][];
}
export interface Label {
  x: number;
  y: number;
  text: string;
  fill: string;
}
/** The page's colours as red, green, blue: `rgba(c, a)` writes one at an opacity, in the syntax every canvas reads. */
export const COLOUR = {
  open: [91, 155, 255],
  draining: [255, 181, 71],
  finalizing: [169, 139, 255],
  ok: [74, 222, 128],
  run: [79, 214, 255],
  bad: [251, 113, 133],
  white: [255, 255, 255],
} as const;
type Rgb = (typeof COLOUR)[keyof typeof COLOUR];
export const rgba = ([r, g, b]: Rgb, a = 1) => (a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${+a.toFixed(3)})`);
const RING_COLOUR: Record<Phase, Rgb> = {
  unborn: COLOUR.white,
  refused: COLOUR.bad,
  open: COLOUR.open,
  draining: COLOUR.draining,
  finalizing: COLOUR.finalizing,
  closed: COLOUR.white,
};
/** Virtual time a new region takes to grow to full size, and a resolved obligation to flash. */
const GROW = 6e6;
const FLASH = 5e6;

export function scene(run: StormRun, bubbles: Bubble[], t: number): { batches: Batch[]; labels: Label[] } {
  const batches = new Map<string, Batch>();
  const batch = (fill: string | undefined, stroke: string | undefined, width = 1) => {
    const key = `${fill}|${stroke}|${width}`;
    let b = batches.get(key);
    if (!b) batches.set(key, (b = { fill, stroke, width, circles: [] }));
    return b;
  };
  const total = end(run);
  const c = cancelAt(run);
  const serverPhase = phase({ ...run.server }, t, run.tasks.every((k) => t >= k.completed));

  // The server: a wide halo under a fine ring, in the colour of its state; green once it has closed clean.
  const closedServer = serverPhase === "closed";
  const sc = closedServer ? COLOUR.ok : RING_COLOUR[serverPhase];
  batch(undefined, rgba(sc, closedServer ? 0.09 : 0.13), 14).circles.push([RING.x, RING.y, RING.r]);
  batch(undefined, rgba(sc, 0.06), 34).circles.push([RING.x, RING.y, RING.r]);
  batch(rgba(sc, 0.035), undefined).circles.push([RING.x, RING.y, RING.r]);
  batch(undefined, rgba(sc, closedServer ? 0.75 : 1), 1.8).circles.push([RING.x, RING.y, RING.r]);
  // The cancel going out: a ring that sweeps out from the middle as the drain begins.
  if (c !== null && t >= c) {
    const p = Math.min(1, (t - c) / Math.max(1, (total - c) * 0.22));
    if (p < 1) batch(undefined, rgba(COLOUR.draining, 0.55 * (1 - p)), 2.5).circles.push([RING.x, RING.y, RING.r * (0.08 + 0.92 * p)]);
  }

  run.requests.forEach((q, i) => {
    const b = bubbles[i];
    if (!b) return;
    const p = requestPhase(q, run, t);
    if (p === "unborn") return;
    if (p === "refused") {
      // Arrived after the cancel and turned away at the door: a faint ring where it would have sat.
      batch(undefined, rgba(COLOUR.white, 0.16), 1).circles.push([b.x, b.y, b.r * 0.42]);
      return;
    }
    const grow = Math.min(1, (t - (q.opened ?? 0)) / GROW);
    const r = b.r * (1 - (1 - grow) ** 3);
    const okAll = q.tasks.every((k) => run.tasks[k]!.outcome === "ok");
    if (p === "closed") {
      // Closed: green. Filled when every task finished; a ring, with the cancelled tasks' amber dots inside,
      // when the cancel reached it and it drained clean.
      batch(rgba(COLOUR.ok, okAll ? 0.2 : 0.06), rgba(COLOUR.ok, okAll ? 0.62 : 0.42), okAll ? 1.2 : 1.1).circles.push([b.x, b.y, r]);
    } else {
      const col = RING_COLOUR[p];
      // Draining and finalizing regions glow: a soft wide ring under the fine one.
      if (p !== "open") batch(undefined, rgba(col, 0.16), 6).circles.push([b.x, b.y, r]);
      batch(rgba(col, p === "open" ? 0.13 : 0.2), rgba(col), p === "open" ? 1.1 : 1.6).circles.push([b.x, b.y, r]);
    }
    // Its tasks, round the middle, with a violet ring while they hold an obligation.
    const n = q.tasks.length;
    q.tasks.forEach((ki, j) => {
      const k = run.tasks[ki]!;
      const ph = taskPhase(k, t);
      if (ph === "wait") return;
      const a = -Math.PI / 2 + (j * 2 * Math.PI) / n;
      const x = b.x + Math.cos(a) * r * 0.46;
      const y = b.y + Math.sin(a) * r * 0.46;
      const dot = Math.max(0.0016, r * 0.19);
      if (p === "closed") {
        batch(ph === "ok" ? rgba(COLOUR.ok, 0.8) : rgba(COLOUR.draining, 0.7), undefined).circles.push([x, y, dot * 0.8]);
        return;
      }
      const col = ph === "run" ? rgba(COLOUR.run) : ph === "cleanup" ? rgba(COLOUR.draining) : ph === "ok" ? rgba(COLOUR.ok) : rgba(COLOUR.white, 0.3);
      batch(col, undefined).circles.push([x, y, dot]);
    });
  });
  for (const o of run.obligations) {
    if (t < o.reserved) continue;
    const q = run.requests[o.r];
    const b = bubbles[o.r];
    if (!q || !b) continue;
    const j = q.tasks.indexOf(o.task);
    if (j < 0) continue;
    const grow = Math.min(1, (t - (q.opened ?? 0)) / GROW);
    const r = b.r * (1 - (1 - grow) ** 3);
    const a = -Math.PI / 2 + (j * 2 * Math.PI) / q.tasks.length;
    const x = b.x + Math.cos(a) * r * 0.46;
    const y = b.y + Math.sin(a) * r * 0.46;
    const dot = Math.max(0.0016, r * 0.19);
    if (t < o.resolved) batch(undefined, rgba(COLOUR.finalizing), 1).circles.push([x, y, dot * 1.9]);
    else if (t < o.resolved + FLASH) {
      // Resolved just now: a ring that spreads and fades, green for a commit, amber for an abort.
      const f = (t - o.resolved) / FLASH;
      const col = o.state === "committed" ? COLOUR.ok : o.state === "aborted" ? COLOUR.draining : COLOUR.bad;
      batch(undefined, rgba(col, 0.9 * (1 - f)), 1.4).circles.push([x, y, dot * (1.9 + 2.2 * f)]);
    }
  }
  const labels: Label[] = [{ x: RING.x, y: RING.y - RING.r - 0.026, text: `server · ${PHASE_WORD[serverPhase].toLowerCase()}${closedServer && run.totals.leaked === 0 ? " · nothing leaked" : ""}`, fill: rgba(sc, closedServer ? 0.9 : 1) }];
  return { batches: [...batches.values()], labels };
}

/** The moment a still picture of a run shows: partway into the drain, where the most is happening. */
export const posterTime = (run: StormRun) => {
  const c = cancelAt(run);
  const total = end(run);
  return c === null ? total * 0.55 : c + (total - c) * 0.32;
};

/** A frame as SVG, for the build: the hero's first paint, and what a visitor without scripts sees. */
export function svg(run: StormRun, t = posterTime(run), size = 720) {
  const f = (x: number) => (x * size).toFixed(1);
  const { batches, labels } = scene(run, layout(run.requests.length), t);
  return `<svg class="field-svg" viewBox="0 0 ${size} ${size}" aria-hidden="true">${batches
    .map(
      (b) =>
        `<g fill="${b.fill ?? "none"}"${b.stroke ? ` stroke="${b.stroke}" stroke-width="${b.width ?? 1}"` : ""}>${b.circles.map(([x, y, r]) => `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}"/>`).join("")}</g>`,
    )
    .join("")}${labels.map((l) => `<text x="${f(l.x)}" y="${f(l.y)}" fill="${l.fill}" text-anchor="middle">${esc(l.text)}</text>`).join("")}</svg>`;
}

/* ---------- Playing a run ---------- */
/** The run from its first arrival to the server closing. */
export const end = (run: StormRun) => Math.max(run.server.closed ?? 0, run.report.now_ns, 1);
/** The server's cancel, if the run had one. */
export const cancelAt = (run: StormRun) => run.server.cancel_requested;

/**
 * How a run plays: its virtual time against the wall-clock milliseconds since the replay began. Up to the
 * cancel, the run plays at one pace; from the cancel until the server closes, the drain plays several times
 * slower, so each region can be seen draining, finalizing and closing; the readout of virtual time says so.
 */
export function timeline(run: StormRun) {
  const total = end(run);
  const c = cancelAt(run);
  if (c === null || c >= total) {
    const dur = 4200;
    return { dur, slowFrom: null as number | null, slowTo: null as number | null, at: (ms: number) => Math.min(total, (ms / dur) * total) };
  }
  // A cancel at 0 ms has nothing before it to play: the replay starts in the drain.
  const before = c > 0 ? Math.min(3200, Math.max(1600, (c / 1e6) * 18)) : 0;
  const drain = total - c;
  const slow = Math.min(3200, Math.max(1800, (drain / 1e6) * 160));
  const dur = before + slow;
  return {
    dur,
    slowFrom: before,
    slowTo: dur,
    at: (ms: number) => (ms < before ? (ms / before) * c : Math.min(total, c + ((ms - before) / slow) * drain)),
  };
}

/** The bubble under a point of the unit square, if any. */
export function bubbleAt(bubbles: Bubble[], x: number, y: number) {
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i]!;
    if ((x - b.x) ** 2 + (y - b.y) ** 2 <= b.r * b.r * 1.15) return i;
  }
  return -1;
}

const TASK_WORD: Record<TaskPhase, string> = { wait: "", run: "working", cleanup: "cleaning up", ok: "done", cancelled: "cleaned up, cancelled" };
/** An obligation kind as the tooltip names it, with its article: "an I/O op". */
const OBLIGATION_WORD: Record<string, [article: string, noun: string]> = { send_permit: ["a", "send permit"], transaction: ["a", "transaction"], io_op: ["an", "I/O op"] };
/** A request at virtual time t, as the hero's tooltip says it: its region, its tasks and what they held. */
export function requestCard(run: StormRun, i: number, t: number) {
  const q = run.requests[i]!;
  const p = requestPhase(q, run, t);
  const head = `<b>Request ${i + 1}</b><span class="tt-ph" data-ph="${p}">${p === "refused" ? "turned away" : PHASE_WORD[p].toLowerCase()}</span>`;
  const when = `<p>arrived at ${shownTime(q.arrival)}${q.closed !== null && t >= q.closed ? `, closed at ${shownTime(q.closed)}` : ""}</p>`;
  if (!q.accepted) return `${head}<p>arrived at ${shownTime(q.arrival)}, after the cancel: the listener had stopped accepting</p>`;
  const rows = q.tasks
    .map((ti) => {
      const k = run.tasks[ti]!;
      const ph = taskPhase(k, t);
      const o = run.obligations.find((x) => x.task === ti);
      const [article, noun] = o ? (OBLIGATION_WORD[o.kind] ?? ["a", o.kind.replaceAll("_", " ")]) : ["", ""];
      const held = !o || t < o.reserved ? "" : t < o.resolved ? `holds ${article} ${noun}` : `${noun} ${o.state}`;
      return ph === "wait" ? "" : `<li data-ph="${ph}"><span>${k.kind}</span>${TASK_WORD[ph]}${held ? ` · ${held}` : ""}</li>`;
    })
    .join("");
  return `${head}${when}<ul>${rows}</ul>`;
}

/* ---------- The words ---------- */
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const n = (x: number) => x.toLocaleString("en-US");
const plural = (k: number, one: string, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;

/**
 * The hero's readouts at virtual time t. Each sits in a box of fixed width (see home.css), so the chips never
 * grow or shrink as a run plays; the oracle count and the trace hash hold their places with dots until the end.
 */
export function chipValues(run: StormRun, t: number, done: boolean) {
  const c = counts(run, t);
  const total = run.report.oracles.length;
  const passed = run.report.oracles.filter((o) => o.passed).length;
  return {
    time: `${(t / 1e6).toFixed(1).padStart(5, " ")} ms`,
    live: String(c.live),
    obl: `${c.held} held · ${c.committed} ✓ · ${c.aborted} ✕`,
    orc: done ? `${String(passed).padStart(2, " ")} / ${total} passed` : `·· / ${total} passed`,
    fp: done ? short(run.report.event_hash) : "············",
  };
}

/** The requests still in flight when the cancel came: accepted, opened before it, not yet closed. */
export function inFlight(run: StormRun) {
  const c = cancelAt(run);
  if (c === null) return 0;
  return run.requests.filter((q) => q.accepted && q.opened !== null && q.opened <= c && (q.closed === null || q.closed > c)).length;
}

/** The numbers the status line tells a run by. */
export interface Story {
  requests: number;
  /** When the server was cancelled, or null. */
  cancel: number | null;
  flying: number;
  committed: number;
  aborted: number;
  leaked: number;
  refused: number;
  closed: number;
  oracles: number;
  failed: number;
}
export function storyOf(run: StormRun): Story {
  const t = run.totals;
  return {
    requests: t.requests,
    cancel: cancelAt(run),
    flying: inFlight(run),
    committed: t.committed,
    aborted: t.aborted,
    leaked: t.leaked,
    refused: t.refused,
    closed: run.server.closed ?? 0,
    oracles: run.report.oracles.length,
    failed: run.report.oracles.filter((o) => !o.passed).length,
  };
}
/** One sentence for a run: what came in, what the cancel found, and how it ended. */
export function story(s: Story) {
  const oracles = s.failed === 0 ? `all ${s.oracles} oracles passed` : `${plural(s.failed, "oracle")} failed`;
  if (s.cancel === null)
    return `${plural(s.requests, "request")}, nothing cancelled: every one finished, ${plural(s.committed, "obligation")} committed, and the server closed at ${shownTime(s.closed)}; ${oracles}.`;
  const leaks = s.leaked === 0 ? "none leaked" : `${n(s.leaked)} leaked`;
  const late = s.refused ? `, ${plural(s.refused, "late arrival")} turned away` : "";
  const closed = `the server closed ${shownTime(s.closed - s.cancel)} later; ${oracles}.`;
  // A cancel that found nothing running (at 0 ms, say, or after the last request) has nothing to drain.
  if (s.flying === 0) return `${plural(s.requests, "request")}; the server was cancelled at ${shownTime(s.cancel)} with nothing in flight${late}, and ${closed}`;
  return `${plural(s.requests, "request")}; the server was cancelled at ${shownTime(s.cancel)} with ${n(s.flying)} in flight. ${s.flying === 1 ? "It" : `All ${n(s.flying)}`} drained: ${plural(s.aborted, "obligation")} aborted, ${leaks}${late}, and ${closed}`;
}
/** A story with the widest numbers any run can show, for the room the status line keeps. */
export const WIDEST: Story = { requests: 888, cancel: 588e6, flying: 888, committed: 888, aborted: 888, leaked: 0, refused: 888, closed: 888.8e6, oracles: 88, failed: 0 };

/** What the hero's status line can say. The same words are written by the build and by the page. */
export const HERO_SAY = {
  recorded: (s: Story) => `<b>Recorded when this page was built:</b> ${esc(story(s))}`,
  running: "Running it in the lab runtime…",
  fetching: (mb: string) => `Downloading the runtime (${mb} MB) for the first run…`,
  /** `seen`: the earlier run with these inputs whose trace this one matched; `differs`: one it didn't. */
  done(k: number, engineMs: number, s: Story, seen: string | null, differs: string | null = null) {
    const head = `<b>Run ${k} in this tab</b> (${engineMs < 10 ? engineMs.toFixed(1) : Math.round(engineMs)} ms of real time): ${esc(story(s))}`;
    if (seen) return `${head} <span class="same">Same trace as ${seen}, bit for bit.</span>`;
    if (differs) return `${head} <span class="diff">A different trace from ${differs}, with the same inputs.</span>`;
    return `${head} Run it again: the trace repeats exactly.`;
  },
  unloaded: (why: string) => `The runtime didn't load: ${esc(why.trim().replace(/[^.!?]$/, "$&."))} Try again; if it keeps failing, reload the page.`,
};

/**
 * The console's sparkline: live tasks across the run, as an SVG path in a 300 × 48 box, with the cancel
 * marked. Drawn by the build for the recorded run and by the page for each new one.
 */
export function sparkline(run: StormRun) {
  const total = end(run);
  const N = 150;
  const live = Array.from({ length: N + 1 }, (_, i) => counts(run, (i / N) * total).live);
  const top = Math.max(1, ...live);
  const pts = live.map((v, i) => `${((i / N) * 300).toFixed(1)},${(46 - (v / top) * 40).toFixed(1)}`);
  const c = cancelAt(run);
  const cx = c === null ? null : ((c / total) * 300).toFixed(1);
  return `<svg viewBox="0 0 300 48" preserveAspectRatio="none" aria-hidden="true"><path class="s-area" d="M0,46 L${pts.join(" L")} L300,46 Z"/><path class="s-line" d="M${pts.join(" L")}"/>${
    cx === null ? "" : `<line class="s-cancel" x1="${cx}" x2="${cx}" y1="2" y2="46"/>`
  }<line class="s-at" x1="0" x2="0" y1="0" y2="48" style="transform:translateX(300px)"/></svg>`;
}
