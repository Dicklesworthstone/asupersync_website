/** At a glance: one card per chapter, each with a small drawing of its idea and a number from the build. */
import * as facts from "../facts";
import { escape } from "../layout";
import { CHAPTER_ORDER, copy, icon } from "../parts";

/** Small drawings, 240 × 132, in the chapter's colour (currentColor) and the page's lines. */
const ART: Record<(typeof CHAPTER_ORDER)[number], string> = {
  regions: `<rect x="34" y="14" width="172" height="104" rx="18" class="a-reg"/><rect x="50" y="40" width="68" height="62" rx="12" class="a-reg2"/><rect x="124" y="40" width="68" height="62" rx="12" class="a-reg2"/><circle cx="72" cy="62" r="5" class="a-task"/><circle cx="96" cy="80" r="5" class="a-task"/><circle cx="146" cy="62" r="5" class="a-task"/><circle cx="170" cy="80" r="5" class="a-task"/><circle cx="120" cy="27" r="5" class="a-task"/>`,
  cancel: `<line x1="20" y1="66" x2="220" y2="66" class="a-line"/><circle cx="40" cy="66" r="9" class="a-dot run"/><circle cx="90" cy="66" r="9" class="a-dot amber"/><circle cx="140" cy="66" r="9" class="a-dot amber2"/><circle cx="190" cy="66" r="9" class="a-dot done"/><text x="40" y="98">run</text><text x="90" y="98">request</text><text x="140" y="98">drain</text><text x="190" y="98">close</text>`,
  obligations: `<rect x="36" y="44" width="54" height="44" rx="10" class="a-box"/><path d="M90 66h40" class="a-line"/><rect x="130" y="44" width="74" height="44" rx="10" class="a-box2"/><text x="63" y="71">reserve</text><text x="167" y="71">commit</text><path d="M150 102l8 8 16-18" class="a-ok"/>`,
  lab: `${[0, 1, 2, 3, 4, 5, 6, 7]
    .map((i) => `<rect x="${24 + i * 25}" y="${30 + (i % 3) * 4}" width="18" height="72" rx="4" class="a-seed${i === 3 ? " hit" : ""}"/>`)
    .join("")}`,
  stack: `${[
    [24, 18, 96, 50],
    [124, 18, 92, 30],
    [124, 52, 44, 16],
    [172, 52, 44, 16],
    [24, 72, 60, 42],
    [88, 72, 52, 42],
    [144, 72, 72, 42],
  ]
    .map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" class="a-tile"/>`)
    .join("")}`,
  proof: `<path d="M40 100 L80 60 L110 80 L150 34 L200 46" class="a-proof"/><circle cx="80" cy="60" r="5" class="a-task"/><circle cx="150" cy="34" r="5" class="a-task"/><path d="M168 96l10 10 22-24" class="a-ok"/>`,
  start: `<rect x="30" y="30" width="180" height="72" rx="12" class="a-box"/><text x="46" y="60" class="a-code">cargo add</text><text x="46" y="84" class="a-code">asupersync</text>`,
};

const CARDS: [id: (typeof CHAPTER_ORDER)[number], colour: string, title: string, blurb: string, stat: () => string][] = [
  ["regions", "#5b9bff", "Every task has an owner", "Regions nest; a region closes only when everything in it has finished.", () => "No orphans, by construction"],
  ["cancel", "#ffb547", "Cancel is a protocol", "Request, drain, finalize: a cancelled task cleans up and returns.", () => `${facts.cancelKinds.length} kinds of cancel, each with its cause`],
  ["obligations", "#a98bff", "Nothing left half-done", "Permits, leases and transactions end in a commit or an abort.", () => `${facts.obligationKinds.length} obligation kinds, counted`],
  ["lab", "#2fd3b0", "Bugs on replay", "Seeded schedules, exhaustive search, receipts that replay a failure.", () => `${facts.oracles.all.length} oracles after every run`],
  ["stack", "#4fd6ff", "A whole runtime", "HTTP/1–3, gRPC, QUIC, databases, telemetry and supervision, first-party.", () => `${facts.fmt(facts.srcLines)} lines in src/`],
  ["proof", "#4ade80", "Checked, not just claimed", "A Lean model, a TLA+ spec, outside conformance suites, fuzzing.", () => `${facts.leanTheorems} Lean theorems, ${facts.fuzzTargets} fuzz targets`],
  ["start", "#6cc8f7", "Get started", "Stable Rust, one line in Cargo.toml, a four-step on-ramp.", () => `v${facts.version} on crates.io`],
];

export const overview = {
  render() {
    if (CARDS.map((c) => c[0]).join() !== CHAPTER_ORDER.join()) throw Error("overview: the cards are out of CHAPTER_ORDER's order");
    const cards = CARDS.map(
      ([id, colour, title, blurb, stat], i) =>
        `<li style="--chapter:${colour}"><a href="#${id}"><span class="glance-art"><svg viewBox="0 0 240 132" aria-hidden="true">${ART[id]}</svg></span><span class="glance-text"><span class="glance-n"><span>${String(i + 1).padStart(2, "0")}</span>${escape(
          title,
        )}</span><span class="glance-blurb">${copy(blurb)}</span><span class="glance-stat">${escape(stat())}${icon("right")}</span></span></a></li>`,
    ).join("");
    return `<section class="sec glance-sec" aria-labelledby="glance-title"><div class="wrap"><div class="sec-head wide reveal"><div><p class="kick small"><span class="joint on" aria-hidden="true"></span>At a glance</p><h2 class="d3" id="glance-title">Seven ideas, <em class="g">one runtime</em>.</h2></div></div><ul class="glance">${cards}</ul></div></section>`;
  },
};
