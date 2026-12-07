/**
 * The hero: a server whose region is cancelled, played through the region map. The page opens on the end of
 * the run the build recorded; the first time the hero is seen, that run plays from the start. Each control
 * runs the lab runtime in the engine and plays the new run; the trace hash says whether it matches one seen
 * before.
 */
import { call, config, latest, warm } from "../client/engine";
import { HERO_SAY, REGION_WORD, chipValues, lane, mapMarkup, oblPhase, regionPhase, span, strip, taskPhase } from "../heromap";
import { HERO, heroRequest, type CancelTarget, type HeroRun } from "../scenes";
import { $, $$, blocked, getJson, hold, problem, reduced, seen, segmented, setAttr, setText, slider, whenIdle } from "./lib";

/** Wall time a run takes to play: about 8 ms per virtual millisecond, within 2.2 s to 4.2 s. */
const playFor = (run: HeroRun) => Math.min(4200, Math.max(2200, (span(run) / 1e6) * 8));

export default function hero(root: HTMLElement) {
  const map = $(root, ".rmap");
  const svg = $(root, ".curve svg").parentElement!;
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const button = $<HTMLButtonElement>(root, "[data-again]");
  const mb = root.dataset.mb ?? "2";
  let target: CancelTarget = HERO.target;
  let at = HERO.at;
  let runs = 0;
  let frame = 0;
  let onScreen = true;
  new IntersectionObserver((list) => (onScreen = list.at(-1)!.isIntersecting)).observe(map);
  // Every trace seen in this tab, by its inputs: the build's run is the first.
  const traces = new Map<string, { hash: string; name: string }>();
  const key = (t: CancelTarget, a: number) => (t === "none" ? "none" : `${t}@${a}`);

  /** Draws the run at virtual time t into the map that `mapMarkup` wrote for it. */
  function draw(run: HeroRun, t: number, done: boolean) {
    const total = span(run);
    for (const r of run.regions) {
      const box = map.querySelector<HTMLElement>(`[data-region="${r.id}"]`);
      if (!box) continue;
      const ph = regionPhase(r, run, t);
      setAttr(box, "data-st", ph);
      box.toggleAttribute("data-cxl", r.cancel_requested !== null && t >= r.cancel_requested);
      setText($(box, ":scope > header .rg-st"), REGION_WORD[ph]);
    }
    for (const k of run.tasks) {
      const row = map.querySelector<HTMLElement>(`[data-task="${k.id}"]`);
      if (!row) continue;
      setAttr(row, "data-ph", taskPhase(k, t));
      const l = lane(k, total, t);
      const [runSeg, cxlSeg] = $$<HTMLElement>(row, ".tk-lane i");
      runSeg!.style.setProperty("--a", l.run[0].toFixed(4));
      runSeg!.style.setProperty("--w", Math.max(0, l.run[1] - l.run[0]).toFixed(4));
      cxlSeg!.style.setProperty("--a", l.cancel[0].toFixed(4));
      cxlSeg!.style.setProperty("--w", Math.max(0, l.cancel[1] - l.cancel[0]).toFixed(4));
    }
    for (const o of run.obligations) {
      const chip = map.querySelector<HTMLElement>(`[data-ob="${o.id}"]`);
      if (chip) setAttr(chip, "data-st", oblPhase(o, t));
    }
    const v = chipValues(run, t, done);
    setText(out("time"), v.time);
    setText(out("obl"), v.obl);
    setText(out("orc"), v.orc);
    setText(out("fp"), v.fp);
    (svg.querySelector(".s-at") as SVGElement).style.transform = `translateX(${((t / total) * 300).toFixed(2)}px)`;
  }

  /** Plays a run from virtual time 0 to its end, then leaves it there. */
  function play(run: HeroRun, then: () => void) {
    cancelAnimationFrame(frame);
    map.innerHTML = mapMarkup(run, 0);
    svg.innerHTML = strip(run);
    const total = span(run);
    if (reduced) {
      draw(run, total, true);
      then();
      return;
    }
    root.removeAttribute("data-done");
    const dur = playFor(run);
    const start = performance.now();
    const step = (now: number) => {
      // Scrolled away mid-run: finish at once rather than animate off screen.
      const p = onScreen ? Math.min(1, (now - start) / dur) : 1;
      draw(run, p * total, p >= 1);
      if (p < 1) frame = requestAnimationFrame(step);
      else {
        root.setAttribute("data-done", "");
        then();
      }
    };
    frame = requestAnimationFrame(step);
  }

  function flag(text: string, tone: "" | "ok" | "busy") {
    const f = out("flag");
    setText(f, text);
    f.className = `flag${tone ? ` ${tone}` : ""}`;
  }

  // The recorded run plays once, the first time the hero is in view.
  let recorded: HeroRun | undefined;
  seen(root, async () => {
    try {
      recorded = await getJson<HeroRun>(config.hero);
    } catch {
      return; // The end state the build wrote stays; the controls still work.
    }
    traces.set(key(HERO.target, HERO.at), { hash: recorded.report.event_hash, name: "the build" });
    // `data-played` marks that the recorded run is in hand (the smoke test waits for it). The run plays in
    // the first idle spell after load, so it never competes with the page's own first layout and paint;
    // without requestIdleCallback the map keeps the end state the build wrote.
    const done = () => root.setAttribute("data-played", "");
    if (runs > 0 || typeof requestIdleCallback !== "function") return done();
    whenIdle(() => (runs === 0 && onScreen ? play(recorded!, done) : done()));
  });

  const run = latest<HeroRun>();
  async function go() {
    if (blocked(button)) return;
    hold(button, true);
    root.setAttribute("data-busy", "");
    out("runs").innerHTML = warm ? HERO_SAY.running : HERO_SAY.fetching(mb);
    flag("Running", "busy");
    const asked = { target, at };
    try {
      const res = await run(heroRequest(asked.target, asked.at));
      if (!res) return;
      const n = ++runs;
      const k = key(asked.target, asked.at);
      const before = traces.get(k);
      const same = before && before.hash === res.result.report.event_hash ? before.name : null;
      if (!before) traces.set(k, { hash: res.result.report.event_hash, name: `run ${n}` });
      play(res.result, () => {
        out("runs").innerHTML = HERO_SAY.done(n, res.ms, span(res.result), same);
        flag(same ? "Same" : "New", same ? "ok" : "");
      });
    } catch (error) {
      out("runs").innerHTML = HERO_SAY.unloaded(problem(error));
      flag("Failed", "");
    } finally {
      hold(button, false);
      root.removeAttribute("data-busy");
    }
  }

  segmented(root, "target", (v) => {
    target = v as CancelTarget;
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
  button.addEventListener("click", () => void go());
  // Warm the engine when the visitor reaches for a control, so the first run doesn't wait for the download.
  root.querySelector(".console")?.addEventListener("pointerenter", () => void (warm || call({ op: "ping" }).catch(() => {})), { once: true });
}
