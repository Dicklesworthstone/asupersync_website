import { actors, type ActorsInput } from "./chapters/actors";
import { DOWNLOADS, PROJECTS, adoption, atLeast } from "./chapters/adoption";
import { cancel } from "./chapters/cancel";
import { lab, type LabInput } from "./chapters/lab";
import { obligations, type ObligationsInput } from "./chapters/obligations";
import { overview } from "./chapters/overview";
import { proof } from "./chapters/proof";
import { regions, type RegionsInput } from "./chapters/regions";
import { stack, type StackInput } from "./chapters/stack";
import { start } from "./chapters/start";
import * as facts from "./facts";
import { HERO_SAY, WIDEST, chipValues, posterTime, sparkline, storyOf, svg } from "./heromap";
import { escape, repo } from "./layout";
import { CHAPTER_ORDER, copy, icon, range, seg, sized, type Chapter } from "./parts";
import { STORM, STORM_COUNTS, type StormRun } from "./scenes";

export const chapters: Chapter[] = [regions.chapter, cancel.chapter, obligations.chapter, lab.chapter, actors.chapter, stack.chapter, proof.chapter, start.chapter];
if (chapters.map((c) => c.id).join() !== CHAPTER_ORDER.join()) throw Error("home: the chapters are out of CHAPTER_ORDER's order");

export const homeNav = chapters
  .map((c) => `<a href="#${c.id}" data-spy="${c.id}" style="--chapter:${c.colour}"><span class="joint" aria-hidden="true"></span>${escape(c.short)}</a>`)
  .join("");

export interface HomeInput {
  engineBytes: number;
  /** The asupersync release the engine was built from, as its stamp records it. */
  engineRelease: string;
  /** The hero's recorded run: the server under load, cancelled. */
  hero: StormRun;
  regions: RegionsInput;
  cancel: Parameters<typeof cancel.render>[0];
  obligations: ObligationsInput;
  lab: LabInput;
  actors: ActorsInput;
  stack: StackInput;
}

/**
 * The hero is a server under load, cancelled: the field fills the right of the screen with every request
 * region the run opened, live readouts float on it, and a console runs along the bottom. On a phone the
 * three stack: words, field, console.
 */
function hero(o: HomeInput) {
  const run = o.hero;
  const mb = (o.engineBytes / 1e6).toFixed(1);
  const still = posterTime(run);
  const v = chipValues(run, still, true);
  const chip = (cls: string, label: string, value: string, tag = "") => `<div class="chip ${cls}"><dt>${label}</dt><dd>${value}${tag}</dd></div>`;
  const s = storyOf(run);
  const key = (cls: string, text: string) => `<li><i class="${cls}"></i>${text}</li>`;
  return `<section class="hero" id="fig-hero" data-fig="hero" data-mb="${mb}" data-done aria-labelledby="hero-title">
<div class="wrap hero-copy">
<p class="pill"><span class="live-dot" aria-hidden="true"></span><span>Cancel-correct async for Rust</span><i aria-hidden="true"></i><span class="wide-only">v${facts.version}</span><i aria-hidden="true" class="xl-only"></i><a class="xl-only" href="#built-on">${atLeast(DOWNLOADS.total)} downloads</a></p>
<h1 class="d1" id="hero-title"><span>Async Rust that</span> <span><em class="g">finishes what it starts</em>.</span></h1>
<p class="lede">${copy("Every task has an owner. A cancel is a protocol, not a drop. Every concurrency bug replays from its seed. Here, live: a real server in asupersync's lab runtime, cancelled mid-flight in your browser, with nothing leaked.")}</p>
<div class="cta"><a class="btn go" href="/start/">Get started${icon("right")}</a><a class="btn" href="${repo}">${icon("star")}Star on GitHub</a></div>
</div>
<div class="hero-field">
${svg(run, still)}
<canvas width="720" height="720" role="img" aria-label="A server region drawn as a large ring, holding one bubble per request in the order they arrived. Each bubble is a region with its tasks inside: open in blue, draining in amber, finalizing in violet, closed in green (filled if it finished, a ring with amber dots if the cancel reached it and it drained clean); a violet ring marks an obligation held. The status line below the controls says what the run did."></canvas>
<dl class="chips">
${chip("c-time", "Virtual time", `<span data-out="time">${v.time}</span>`, `<em class="slowmo">slow motion</em>`)}
${chip("c-live", "Tasks live", `<span data-out="live">${v.live}</span>`)}
${chip("c-obl", "Obligations", `<span data-out="obl">${v.obl}</span>`)}
${chip("c-orc", "Oracles", `<span data-out="orc">${v.orc}</span>`)}
${chip("c-fp", "Trace", `<span data-out="fp">${v.fp}</span>`, `<em class="flag" data-out="flag">Recorded</em>`)}
</dl>
<ul class="field-key" aria-hidden="true">${key("k-open", "open")}${key("k-drain", "draining")}${key("k-fin", "finalizing")}${key("k-done", "closed")}${key("k-ob", "obligation held")}${key("k-late", "turned away")}</ul>
<noscript><p class="field-quiet">The live runs need JavaScript; this is the run the build recorded.</p></noscript>
</div>
<div class="wrap hero-console">
<div class="console" role="group" aria-labelledby="console-title">
<p class="micro console-title" id="console-title"><span class="live-dot" aria-hidden="true"></span>Run it in this tab</p>
<div class="console-sets">
<div><p class="micro" aria-hidden="true">Requests</p>${seg("requests", "Requests the server takes", STORM_COUNTS.map((n) => [String(n), String(n)]), String(STORM.requests))}</div>
<div><p class="micro" aria-hidden="true">Cancel</p>${seg("cancel", "What to cancel", [["server", "Server"], ["none", "Nothing"]], "server")}</div>
</div>
<div class="console-dials">${range("at", "Cancel at", STORM.min, STORM.max, STORM.step, STORM.at, `${STORM.at} ms`)}</div>
<div class="console-run">
<div class="curve" aria-hidden="true"><p class="micro">Tasks live</p>${sparkline(run)}</div>
<button type="button" class="btn go sm" data-again>${icon("redo")}Run again</button>
</div>
</div>
${sized({ className: "runs", attrs: 'data-out="runs" aria-live="polite"' }, HERO_SAY.recorded(s), [
  HERO_SAY.recorded(WIDEST),
  HERO_SAY.running,
  HERO_SAY.fetching(mb),
  HERO_SAY.done(88, 88.8, WIDEST, "the build"),
  HERO_SAY.done(88, 88.8, WIDEST, "run 88"),
  HERO_SAY.done(88, 88.8, WIDEST, null),
  HERO_SAY.unloaded("The engine's worker stopped: a long reason that wraps."),
])}
<p class="hero-note">${copy(`asupersync's own \`LabRuntime\` (${o.engineRelease}), compiled to WebAssembly (${mb} MB), runs every request here in a Web Worker on virtual time: the same inputs give the same trace, bit for bit, on every machine.`)}</p>
</div>
</section>`;
}

function stats() {
  // A card's number links to the section that shows it.
  const items: [string, string, string, string][] = [
    [atLeast(DOWNLOADS.total), "downloads", `On crates.io, ${atLeast(DOWNLOADS.recent)} of them in the last 90 days`, "#built-on"],
    [String(PROJECTS.length), "projects built on it", "From AI coding-agent tools to a SQLite with concurrent writers", "#built-on"],
    [facts.fmt(facts.tests), "test functions", `In the source tree, plus ${facts.fmt(facts.fuzzTargets)} fuzz targets`, "#tests"],
    [`${facts.h2spec.passed}/${facts.h2spec.total}`, "h2spec, strict", "The native HTTP/2 listener against the independent conformance suite", "#conformance"],
    [
      String(facts.leanTheorems),
      "Lean theorems",
      `${facts.leanInvariants.length} invariants of the runtime's model, ${facts.leanSorry === 0 ? "no `sorry`" : `${facts.leanSorry} \`sorry\` left`}`,
      "#model",
    ],
    ["0", "tokio in the default build", "The runtime, HTTP, gRPC and QUIC are asupersync's own", "#inside"],
  ];
  return `<section class="stats-band" aria-label="Asupersync in numbers"><div class="wrap"><ul class="stats">${items
    .map(([n, label, note, to]) => `<li><a href="${to}"><b>${n}</b><strong>${label}</strong><span>${copy(note)}</span></a></li>`)
    .join("")}</ul></div></section>`;
}

export function home(o: HomeInput) {
  return [
    hero(o),
    stats(),
    adoption(),
    overview.contrast(),
    overview.render(),
    regions.render(o.regions),
    cancel.render(o.cancel),
    obligations.render(o.obligations),
    lab.render(o.lab),
    actors.render(o.actors),
    stack.render(o.stack),
    proof.render(),
    start.render(),
  ].join("\n");
}
