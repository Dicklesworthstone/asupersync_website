/**
 * Every word arrives: one text through one channel, sent by two writers, played back on the run's own
 * virtual clock. The build writes the recorded run with each word's time on it, so the figure can replay
 * that run when it first comes into view without asking the engine; every later run comes from the engine.
 */
import { latest } from "../client/engine";
import { TWO_CITIES, WORDS, wordsOf, wordsRequest, type WordsRun } from "../scenes";
import { WORDS_SAY, tallyOf, wordsTally, wordsText } from "../views";
import { $, $$, problem, reduced, seen, segmented, setHTML, slider } from "./lib";

/** How long a run takes to play back, whatever its virtual length. */
const PLAY_MS = 2800;
const LANES = ["dropped", "reserved"] as const;

export default function words(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const own = $(root, ".wd-own");
  const area = $<HTMLTextAreaElement>(own, "textarea");
  const dickens = wordsOf(TWO_CITIES);
  let text = dickens;
  let tick: number = WORDS.tick_ms;
  let seed: number = WORDS.seed;
  let frame = 0;
  const run = latest<WordsRun>();

  /** Plays the run the lanes now hold: every word hidden, then shown as the reader took it (or struck out as the tick dropped it). */
  function play(final: { [K in (typeof LANES)[number]]: string }) {
    cancelAnimationFrame(frame);
    const lanes = LANES.map((k) => {
      const spans = $$<HTMLElement>(out(`text-${k}`), ".w");
      const events = spans
        .map((s) => ({ s, t: Number(s.dataset.t), cls: s.classList.contains("lost") ? "lost" : "got" }))
        .sort((a, b) => a.t - b.t);
      return { k, spans, events, at: 0, got: 0, lost: 0 };
    });
    const end = Math.max(...lanes.flatMap((l) => l.events.map((e) => e.t)), 1);
    if (reduced) return;
    for (const l of lanes) for (const s of l.spans) s.className = "w wait";
    const total = text.length;
    const t0 = performance.now();
    const step = (now: number) => {
      const vt = (Math.min(1, (now - t0) / PLAY_MS) * end);
      for (const l of lanes) {
        let moved = false;
        while (l.at < l.events.length && l.events[l.at]!.t <= vt) {
          const e = l.events[l.at++]!;
          e.s.className = `w ${e.cls} in`;
          if (e.cls === "lost") l.lost++;
          else l.got++;
          moved = true;
        }
        if (moved) setHTML(out(`tally-${l.k}`), tallyOf(l.got, l.lost, total, null));
      }
      if (vt < end) frame = requestAnimationFrame(step);
      else for (const l of lanes) setHTML(out(`tally-${l.k}`), final[l.k]);
    };
    frame = requestAnimationFrame(step);
  }

  async function go() {
    if (!text.length) {
      out("say").innerHTML = "Type a few words first.";
      return;
    }
    root.setAttribute("data-busy", "");
    out("say").innerHTML = WORDS_SAY.running;
    let res;
    try {
      res = await run(wordsRequest(text, tick, seed));
    } catch (error) {
      out("say").innerHTML = WORDS_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    const sent = text;
    for (const k of LANES) setHTML(out(`text-${k}`), wordsText(sent, r[k]));
    out("say").innerHTML = WORDS_SAY.done(r, res.ms);
    root.removeAttribute("data-busy");
    play({ dropped: wordsTally(r, "dropped"), reserved: wordsTally(r, "reserved") });
  }

  slider(
    root,
    "tick",
    (v) => `${v} ms`,
    (v) => {
      tick = v;
      void go();
    },
  );
  segmented(root, "text", (v) => {
    own.hidden = v !== "own";
    if (v === "own") {
      area.focus();
      return;
    }
    text = dickens;
    void go();
  });
  $(root, "[data-send]").addEventListener("click", () => {
    text = wordsOf(area.value);
    void go();
  });
  // Each send draws a new seed: new stalls, so the dropped writer loses different words.
  $(root, "[data-again]").addEventListener("click", () => {
    seed++;
    void go();
  });
  // The recorded run, replayed once the figure is on screen.
  const tallies = { dropped: out("tally-dropped").innerHTML, reserved: out("tally-reserved").innerHTML };
  seen(root, () => play(tallies));
}
