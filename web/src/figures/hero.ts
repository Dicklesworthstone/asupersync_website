/**
 * The hero: a busy server cancelled, drawn on a canvas. The page opens on a still of the run the build
 * recorded (an SVG the build wrote from the same drawing); the first time the hero is seen, that run plays
 * from the start. Each control runs the lab runtime in the engine and plays the new run; the trace hash
 * says whether it matches one seen before with the same inputs.
 */
import { call, config, latest, warm } from "../client/engine";
import { HERO_SAY, bubbleAt, chipValues, end, layout, posterTime, requestCard, scene, sparkline, storyOf, timeline, type Bubble } from "../heromap";
import { STORM, stormRequest, type StormCancel, type StormRun } from "../scenes";
import { $, blocked, getJson, hold, problem, reduced, seen, segmented, setText, slider, whenIdle } from "./lib";

export default function hero(root: HTMLElement) {
  const field = $(root, ".hero-field");
  const canvas = $<HTMLCanvasElement>(field, "canvas");
  const ctx = canvas.getContext("2d")!;
  const curve = $(root, ".curve");
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const button = $<HTMLButtonElement>(root, "[data-again]");
  const mb = root.dataset.mb ?? "2";
  let requests: number = STORM.requests;
  let cancel: StormCancel = "server";
  let at = STORM.at;
  let runs = 0;
  /** Runs asked for and not yet settled: the hero stays busy until the last of them is drawn. */
  let pending = 0;
  let frame = 0;
  let onScreen = true;
  new IntersectionObserver((list) => (onScreen = list.at(-1)!.isIntersecting)).observe(field);
  // Every trace seen in this tab, by its inputs: the build's run is the first.
  const traces = new Map<string, { hash: string; name: string }>();
  const key = (n: number, c: StormCancel, a: number) => (c === "none" ? `${n}/none` : `${n}/${a}`);

  // What is on show, so a resize can draw it again.
  let shown: { run: StormRun; bubbles: Bubble[]; t: number } | null = null;

  /** Sizes the canvas's backing store to its box, at up to twice the screen's density. */
  function fit() {
    const w = canvas.clientWidth || 600;
    const px = Math.round(w * Math.min(2, devicePixelRatio || 1));
    if (canvas.width !== px) {
      canvas.width = px;
      canvas.height = px;
      return true;
    }
    return false;
  }

  function paint(run: StormRun, bubbles: Bubble[], t: number) {
    shown = { run, bubbles, t };
    const S = canvas.width;
    const k = S / 720;
    ctx.clearRect(0, 0, S, S);
    const { batches, labels } = scene(run, bubbles, t);
    for (const b of batches) {
      ctx.beginPath();
      for (const [x, y, r] of b.circles) {
        ctx.moveTo((x + r) * S, y * S);
        ctx.arc(x * S, y * S, Math.max(0.5, r * S), 0, Math.PI * 2);
      }
      if (b.fill) {
        ctx.fillStyle = b.fill;
        ctx.fill();
      }
      if (b.stroke) {
        ctx.strokeStyle = b.stroke;
        ctx.lineWidth = (b.width ?? 1) * k;
        ctx.stroke();
      }
    }
    // 12.5 px in a 720 px field, and never under 11 px on screen.
    const dpr = S / (canvas.clientWidth || S);
    ctx.font = `500 ${Math.round(Math.max(12.5 * k, 11 * dpr))}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    for (const l of labels) {
      ctx.fillStyle = l.fill;
      ctx.fillText(l.text.toUpperCase(), l.x * S, l.y * S);
    }
  }

  /** The readouts and the sparkline's playhead at virtual time t. */
  function readouts(run: StormRun, t: number, done: boolean) {
    const v = chipValues(run, t, done);
    setText(out("time"), v.time);
    setText(out("live"), v.live);
    setText(out("obl"), v.obl);
    setText(out("orc"), v.orc);
    setText(out("fp"), v.fp);
    curve.querySelector<SVGElement>(".s-at")!.style.transform = `translateX(${((t / end(run)) * 300).toFixed(2)}px)`;
  }

  /** Shows a run at virtual time t: the canvas takes over from the build's still on its first frame. */
  function show(run: StormRun, bubbles: Bubble[], t: number, done: boolean) {
    fit();
    paint(run, bubbles, t);
    readouts(run, t, done);
    field.setAttribute("data-drawn", "");
    // A request being pointed at while the run plays: its card follows the run.
    if (tipped >= 0 && run.requests[tipped]) tip.innerHTML = requestCard(run, tipped, t);
  }

  /** Plays a run from virtual time 0 to its end, then leaves it there. */
  function play(run: StormRun, then: () => void) {
    cancelAnimationFrame(frame);
    // A new run may lay its requests out differently: the card waits for the pointer to move again.
    tip.hidden = true;
    tipped = -1;
    const bubbles = layout(run.requests.length);
    curve.querySelector("svg")!.outerHTML = sparkline(run);
    if (reduced) {
      show(run, bubbles, posterTime(run), true);
      then();
      return;
    }
    root.removeAttribute("data-done");
    const line = timeline(run);
    const start = performance.now();
    const step = (now: number) => {
      // Scrolled away mid-run: finish at once rather than animate off screen.
      const ms = onScreen ? now - start : line.dur;
      const finished = ms >= line.dur;
      root.toggleAttribute("data-slow", !finished && line.slowFrom !== null && ms >= line.slowFrom);
      show(run, bubbles, finished ? end(run) : line.at(ms), finished);
      if (!finished) frame = requestAnimationFrame(step);
      else {
        root.setAttribute("data-done", "");
        then();
      }
    };
    frame = requestAnimationFrame(step);
  }

  function flag(text: string, tone: "" | "ok" | "busy" | "bad") {
    const f = out("flag");
    setText(f, text);
    f.className = `flag${tone ? ` ${tone}` : ""}`;
  }

  // A new size draws what is on show again at the new resolution.
  new ResizeObserver(() => {
    if (shown && fit()) paint(shown.run, shown.bubbles, shown.t);
  }).observe(canvas);

  // Pointing at a request (with a mouse or a pen) says what it is doing at the moment on show.
  const tip = document.createElement("div");
  tip.className = "field-tip";
  tip.hidden = true;
  field.append(tip);
  let tipped = -1;
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || !shown) return;
    const box = canvas.getBoundingClientRect();
    const i = bubbleAt(shown.bubbles, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    const q = i < 0 ? undefined : shown.run.requests[i];
    if (!q || (q.accepted ? q.opened === null || shown.t < q.opened : shown.t < q.arrival)) {
      tip.hidden = true;
      tipped = -1;
      return;
    }
    tip.innerHTML = requestCard(shown.run, i, shown.t);
    tipped = i;
    tip.hidden = false;
    // Above its bubble, or below one near the top of the field.
    const b = shown.bubbles[i]!;
    const below = b.y < 0.3;
    tip.classList.toggle("below", below);
    tip.style.left = `${(b.x * 100).toFixed(2)}%`;
    tip.style.top = `${((below ? b.y + b.r : b.y - b.r) * 100).toFixed(2)}%`;
  });
  canvas.addEventListener("pointerleave", () => {
    tip.hidden = true;
    tipped = -1;
  });

  // The recorded run plays once, the first time the hero is in view.
  seen(root, async () => {
    let recorded: StormRun;
    try {
      recorded = await getJson<StormRun>(config.hero);
    } catch {
      return; // The still the build wrote stays; the controls still work.
    }
    traces.set(key(STORM.requests, "server", STORM.at), { hash: recorded.report.event_hash, name: "the build" });
    // `data-played` marks that the recorded run is in hand (the smoke test waits for it). The run plays in the
    // first idle spell after load, so it never competes with the page's own first layout and paint; without
    // requestIdleCallback the field keeps the still the build drew. A visitor's own run, asked for before
    // then, takes its place.
    const done = () => root.setAttribute("data-played", "");
    const quiet = () => runs === 0 && pending === 0;
    if (!quiet() || typeof requestIdleCallback !== "function") return done();
    whenIdle(() => (quiet() && onScreen ? play(recorded, done) : done()));
  });

  const run = latest<StormRun>();
  // Every change to a control asks for a run; `latest` drops the ones overtaken before their result is drawn,
  // so the field always ends on what the controls say.
  async function go() {
    pending++;
    hold(button, true);
    root.setAttribute("data-busy", "");
    out("runs").innerHTML = warm ? HERO_SAY.running : HERO_SAY.fetching(mb);
    flag("Running", "busy");
    const asked = { requests, cancel, at };
    try {
      const res = await run(stormRequest(asked.requests, asked.cancel, asked.at));
      if (!res) return;
      const n = ++runs;
      const k = key(asked.requests, asked.cancel, asked.at);
      const hash = res.result.report.event_hash;
      const before = traces.get(k);
      if (!before) traces.set(k, { hash, name: `run ${n}` });
      const same = before && before.hash === hash ? before.name : null;
      const differs = before && before.hash !== hash ? before.name : null;
      play(res.result, () => {
        out("runs").innerHTML = HERO_SAY.done(n, res.ms, storyOf(res.result), same, differs);
        flag(same ? "Same" : differs ? "Differs" : "New", same ? "ok" : differs ? "bad" : "");
      });
    } catch (error) {
      out("runs").innerHTML = HERO_SAY.unloaded(problem(error));
      flag("Failed", "bad");
    } finally {
      if (--pending === 0) {
        hold(button, false);
        root.removeAttribute("data-busy");
      }
    }
  }

  segmented(root, "requests", (v) => {
    requests = Number(v);
    void go();
  });
  segmented(root, "cancel", (v) => {
    cancel = v as StormCancel;
    root.toggleAttribute("data-uncancelled", cancel === "none");
    void go();
  });
  slider(
    root,
    "at",
    (v) => `${v} ms`,
    (v) => {
      at = v;
      void go();
    },
  );
  // The button is marked unavailable while a run is out; the controls above may still change the run.
  button.addEventListener("click", () => {
    if (!blocked(button)) void go();
  });
  // Warm the engine when the visitor reaches for a control, so the first run doesn't wait for the download.
  root.querySelector(".console")?.addEventListener("pointerenter", () => void (warm || call({ op: "ping" }).catch(() => {})), { once: true });
}
