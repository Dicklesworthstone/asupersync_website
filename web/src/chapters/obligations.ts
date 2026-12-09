/** Chapter 3: obligations (two-phase effects the runtime counts) and capabilities. */
import { codebox } from "../code";
import { obligationKinds } from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, figure, footItem, range, section, seg, sized, type Chapter } from "../parts";
import { TWO_CITIES, WORDS, wordsOf, type LeakRun, type LeakVariant, type WordsRun } from "../scenes";
import { snippet } from "../engine-code";
import { LEAK_SAY, WORDS_SAY, oracleList, wordsTally, wordsText } from "../views";

const chapter: Chapter = {
  id: "obligations",
  label: "Obligations",
  short: "Obligations",
  colour: "#a98bff",
  title: "Nothing left *half-done*.",
  thesis: "Permits, leases and transactions must end in a commit or an abort, and the runtime counts every one. Cancel midway and it aborts cleanly; forget one and the lab names it.",
  sections: [
    ["two-phase", "Every word arrives"],
    ["leak", "One forgotten line"],
    ["capabilities", "Effects need permission"],
  ],
};

export interface ObligationsInput {
  leak: Record<LeakVariant, LeakRun>;
  /** The recorded run of the default text, and runs the slider can reach, for the status line's room. */
  words: WordsRun;
  wordsRoom: WordsRun[];
}

const KIND_SAY: Record<string, string> = {
  SendPermit: "a reserved slot in a channel",
  Ack: "a message that must be acknowledged",
  Lease: "a lease on a resource",
  IoOp: "an I/O operation in flight",
  SemaphorePermit: "a semaphore permit",
  Transaction: "a database transaction",
};

/** A writer's lane: what it does, how many words reached the reader, and the text as the reader got it. */
function wordsLane(run: WordsRun, which: "dropped" | "reserved", words: string[]) {
  const [tag, name] =
    which === "dropped"
      ? ['<span class="wd-tag bad">select! way</span>', "<code>send</code> owns the word; the tick drops it"]
      : ['<span class="wd-tag ok">two-phase</span>', "<code>reserve</code> first; <code>send</code> commits"];
  return `<div class="wd-lane ${which}"><p class="wd-name">${tag}<span>${name}</span></p>
<p class="wd-tally" data-out="tally-${which}">${wordsTally(run, which)}</p>
<p class="wd-text" data-out="text-${which}">${wordsText(words, run[which])}</p></div>`;
}

function twoPhase(o: ObligationsInput) {
  for (const k of obligationKinds) if (!KIND_SAY[k]) throw Error(`obligations: ObligationKind::${k} has no description`);
  const run = o.words;
  const words = wordsOf(TWO_CITIES);
  if (run.count !== words.length) throw Error(`obligations: the recorded words run sent ${run.count} words, not ${words.length}`);
  // The longest the status line can get: a visitor's text of the most words, with three-digit counts.
  const most = WORDS.maxWords;
  const longest: WordsRun = {
    ...run,
    count: most,
    tick_ms: WORDS.max,
    dropped: { ...run.dropped, arrived: [], lost: Array.from({ length: most - 1 }, (_, i) => [i, 0]) },
    reserved: { ...run.reserved, arrived: Array.from({ length: most }, (_, i) => [i, 0]), ticks: most * 2 },
  };
  return section({
    id: "two-phase",
    eyebrow: "Two-phase effects",
    title: "Every word *arrives*.",
    kicker:
      "A writer sends a text word by word; the reader stalls now and then, and every few milliseconds the writer stops waiting. Race a one-step `send` and the word dies with the losing future. Race `reserve` and nothing leaves your hands until `send` commits.",
    body: figure({
      name: "words",
      kind: "live",
      todo: "One text, one channel, two writers",
      className: "fig-words",
      body: `<div class="wd-ctl">${seg("text", "Text", [["dickens", "A Tale of Two Cities"], ["own", "Your own words"]], "dickens")}${range("tick", "Stop waiting after", WORDS.min, WORDS.max, 1, run.tick_ms, `${run.tick_ms} ms`)}<button type="button" class="btn sm" data-again>Send it again</button></div>
<div class="wd-own" hidden><textarea rows="3" maxlength="2400" spellcheck="false" aria-label="Your own words, up to ${WORDS.maxWords}" placeholder="Type or paste up to ${WORDS.maxWords} words. They go to the engine in this tab and nowhere else."></textarea><button type="button" class="btn sm go" data-send>Send these words</button></div>
<div class="wd-lanes">${wordsLane(run, "dropped", words)}${wordsLane(run, "reserved", words)}</div>
${sized({ className: "wd-say", attrs: 'data-out="say" aria-live="polite"' }, WORDS_SAY.done(run, null), [...o.wordsRoom.map((r) => WORDS_SAY.done(r, 999)), WORDS_SAY.done(longest, 999), WORDS_SAY.running, WORDS_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}
<details class="fold"><summary>The two writers, as they ran</summary><div class="wd-code">${codebox({ label: "the select! way", source: snippet("words-dropped"), lang: "rust", copy: false })}${codebox({ label: "reserve, then send", source: snippet("words-reserved"), lang: "rust", copy: false })}</div></details>`,
      foot: `<ul class="okinds">${obligationKinds.map((k) => `<li title="${escape(KIND_SAY[k]!)}"><code>${k}</code></li>`).join("")}</ul>`,
      note: "Both writers run asupersync's code in the lab; `combinator::Select` drops its loser, as `tokio::select!` does. A cancel from the runtime hands the word back, as `SendError::Cancelled(word)`. A held permit is an obligation, one of the kinds above, and a region can't close while one is open.",
    }),
  });
}

function leak(o: ObligationsInput) {
  const correct = snippet("leak-correct");
  const leaky = snippet("leak-leaky");
  const run = o.leak.correct;
  return section({
    id: "leak",
    eyebrow: "Caught by the lab",
    title: "One *forgotten* line.",
    kicker: "A worker holds a lease when the cancel lands. One version aborts it; the other forgets. Both compile and both run. Only one gets past the lab.",
    body: figure({
      name: "leak",
      kind: "live",
      todo: "Switch the cleanup line off, and see what the lab says",
      className: "fig-leak",
      body: `${seg("variant", "Cleanup", [["correct", "With the abort"], ["leaky", "Without it"]], "correct")}
<div class="leak-grid">
<div class="leak-code"><div class="pair-panel" data-panel="correct">${codebox({ label: "the worker, as it ran", source: correct, lang: "rust", copy: false })}</div><div class="pair-panel" data-panel="leaky" hidden>${codebox({ label: "the worker, as it ran", source: leaky, lang: "rust", copy: false })}</div></div>
<div class="leak-out"><p class="micro">What the lab reported</p>${sized({ tag: "ul", className: "oracles", attrs: 'data-out="oracles"' }, oracleList(run), [oracleList(o.leak.leaky)])}
${sized({ className: "leak-say", attrs: 'data-out="say" aria-live="polite"' }, LEAK_SAY.verdict(run), [LEAK_SAY.verdict(o.leak.leaky), LEAK_SAY.running, LEAK_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}</div>
</div>`,
      note: "The code the engine runs, in `LabRuntime`. The first eight oracle verdicts, failures first.",
    }),
  });
}

function capabilities() {
  const caps: [string, string][] = [
    ["SPAWN", "start tasks in the region"],
    ["TIME", "read the clock, sleep, set timers"],
    ["RANDOM", "draw entropy"],
    ["IO", "open sockets and files"],
    ["REMOTE", "start work on another node"],
  ];
  return section({
    id: "capabilities",
    eyebrow: "Capabilities",
    title: "Effects need *permission*.",
    kicker: "`Cx` carries its capabilities in its type. Hand code a narrowed context and it can't spawn, sleep or touch the network, and narrowing only goes one way.",
    layout: "split",
    body: figure({
      name: "caps",
      todo: "The capability row, and what each one allows",
      body: `<ul class="caps">${caps.map(([c, what]) => `<li><code>${c}</code><span>${escape(what)}</span></li>`).join("")}</ul>`,
      foot: `<ul class="fkey">${footItem("→", "Narrow", "`Cx::restrict` returns a context with fewer capabilities, checked by the compiler.")}${footItem("✕", "Refused", "I/O entry points without `IO` fail with `ASUP-E009` at run time.")}${footItem("=", "Lab", "The same code gets virtual time and seeded randomness through the same `Cx`.")}</ul>`,
    }),
  });
}

export const obligations = {
  chapter,
  render: (o: ObligationsInput) => [chapterOpen(chapter), twoPhase(o), leak(o), capabilities(), chapterClose].join("\n"),
};
