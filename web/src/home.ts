import { cancel } from "./chapters/cancel";
import { lab, type LabInput } from "./chapters/lab";
import { obligations, type ObligationsInput } from "./chapters/obligations";
import { overview } from "./chapters/overview";
import { proof } from "./chapters/proof";
import { regions, type RegionsInput } from "./chapters/regions";
import { stack, type StackInput } from "./chapters/stack";
import { start } from "./chapters/start";
import * as facts from "./facts";
import { HERO_SAY, chipValues, mapMarkup, span, strip } from "./heromap";
import { escape, repo } from "./layout";
import { CHAPTER_ORDER, copy, icon, range, seg, sized, type Chapter } from "./parts";
import { HERO, TARGETS, type HeroRun } from "./scenes";

export const chapters: Chapter[] = [regions.chapter, cancel.chapter, obligations.chapter, lab.chapter, stack.chapter, proof.chapter, start.chapter];
if (chapters.map((c) => c.id).join() !== CHAPTER_ORDER.join()) throw Error("home: the chapters are out of CHAPTER_ORDER's order");

export const homeNav = chapters
  .map((c) => `<a href="#${c.id}" data-spy="${c.id}" style="--chapter:${c.colour}"><span class="joint" aria-hidden="true"></span>${escape(c.short)}</a>`)
  .join("");

export interface HomeInput {
  engineBytes: number;
  /** The asupersync release the engine was built from, as its stamp records it. */
  engineRelease: string;
  hero: HeroRun;
  regions: RegionsInput;
  cancel: Parameters<typeof cancel.render>[0];
  obligations: ObligationsInput;
  lab: LabInput;
  stack: StackInput;
}

function hero(o: HomeInput) {
  const run = o.hero;
  const mb = (o.engineBytes / 1e6).toFixed(1);
  const v = chipValues(run, span(run), true);
  const chip = (cls: string, label: string, value: string, tag = "") => `<div class="chip ${cls}"><dt>${label}</dt><dd>${value}${tag}</dd></div>`;
  return `<section class="hero" id="fig-hero" data-fig="hero" data-mb="${mb}" data-done aria-labelledby="hero-title">
<div class="wrap hero-copy">
<p class="pill"><span class="live-dot" aria-hidden="true"></span><span>Cancel-correct async for Rust</span><i aria-hidden="true"></i><span class="wide-only">v${facts.version}</span></p>
<h1 class="d1" id="hero-title"><span>Async Rust that</span> <span><em class="g">finishes what it starts</em>.</span></h1>
<p class="lede">${copy("Every task belongs to a region, and a region closes only when everything in it has finished. Cancelling asks a task to stop, lets it clean up, and waits for it. A lab runtime replays any schedule from its seed, so a concurrency bug fails the same way every time.")}</p>
<div class="cta"><a class="btn go" href="/start/">Get started${icon("right")}</a><a class="btn" href="${repo}">${icon("star")}Star on GitHub</a></div>
</div>
<div class="hero-field">
<div class="rmap" role="img" aria-label="A server region holding a listener, a metrics task and two request regions, each with its tasks and the obligations they hold. Each region is marked open, draining, finalizing or closed, and each obligation held, committed or aborted, as the run on show plays. The status line below the controls says what the run did.">${mapMarkup(run)}</div>
<dl class="chips">
${chip("c-time", "Virtual time", `<span data-out="time">${v.time}</span>`)}
${chip("c-obl", "Obligations", `<span data-out="obl">${v.obl}</span>`)}
${chip("c-orc", "Oracles", `<span data-out="orc">${v.orc}</span>`)}
${chip("c-fp", "Trace", `<span data-out="fp">${v.fp}</span>`, `<em class="flag" data-out="flag">Recorded</em>`)}
</dl>
</div>
<div class="wrap hero-console">
<div class="console" role="group" aria-labelledby="console-title">
<p class="micro console-title" id="console-title"><span class="live-dot" aria-hidden="true"></span>Run it in this tab</p>
<div><p class="micro" aria-hidden="true">Cancel</p>${seg("target", "Region to cancel in the hero", TARGETS, HERO.target)}</div>
<div class="console-dials">${range("at", "At", HERO.min, HERO.max, HERO.step, HERO.at, `${HERO.at} ms`)}</div>
<div class="console-run">
<div class="curve" aria-hidden="true"><p class="micro">Trace</p>${strip(run)}</div>
<button type="button" class="btn go sm" data-again>${icon("redo")}Run again</button>
</div>
</div>
${sized({ className: "runs", attrs: 'data-out="runs" aria-live="polite"' }, HERO_SAY.recorded(HERO.target, HERO.at, run), [
  HERO_SAY.running,
  HERO_SAY.fetching(mb),
  HERO_SAY.done(88, 88.8, 8888e6, "the build"),
  HERO_SAY.done(88, 88.8, 8888e6, "run 88"),
  HERO_SAY.done(88, 88.8, 8888e6, null),
  HERO_SAY.unloaded("The engine's worker stopped: a long reason that wraps."),
])}
<p class="hero-note">${copy(`This is asupersync's deterministic lab runtime (\`LabRuntime\`, asupersync ${o.engineRelease}, with a small fix that lets it start on wasm32) compiled to WebAssembly (${mb} MB) and run in a Web Worker. Time is virtual: a task that sleeps 300 ms costs nothing to simulate, and the same inputs give the same trace on every machine.`)}</p>
</div>
</section>`;
}

function stats() {
  const items: [string, string, string, string][] = [
    [facts.fmt(facts.tests), "test functions", `In the source tree, plus ${facts.fmt(facts.fuzzTargets)} fuzz targets`, "#tests"],
    [String(facts.oracles.all.length), "invariant oracles", `${facts.oracles.fed.length} of them fed from runtime state on every lab run`, "#oracles"],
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
    overview.render(),
    regions.render(o.regions),
    cancel.render(o.cancel),
    obligations.render(o.obligations),
    lab.render(o.lab),
    stack.render(o.stack),
    proof.render(),
    start.render(),
  ].join("\n");
}
