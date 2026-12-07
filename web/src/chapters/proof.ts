/** Chapter 6: what is checked, and by what: a Lean model, a model checker, outside suites, tests and fuzzing. */
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, section, type Chapter } from "../parts";

const chapter: Chapter = {
  id: "proof",
  label: "Proof",
  short: "Proof",
  colour: "#4ade80",
  title: "Checked, *not just claimed*.",
  thesis: "The rules are proved in Lean, model-checked in TLA+, held to outside conformance suites and hammered by hundreds of fuzzers.",
  sections: [
    ["model", "Proved in Lean"],
    ["conformance", "Outside suites"],
    ["maths", "The mathematics inside"],
    ["tests", "Tests and fuzzing"],
  ],
};

const INVARIANT_SHORT: Record<string, string> = {
  "Structured concurrency: every task is owned by exactly one region": "Every task has exactly one owning region",
  "Region close = quiescence": "A closed region holds nothing",
  "Cancellation is a protocol: request -> drain -> finalize (idempotent)": "Cancel is request, drain, finalize, once",
  "Losers are drained after races": "Race losers are drained",
  "No obligation leaks": "No obligation leaks",
  "No ambient authority": "No ambient authority",
};

function model() {
  const max = Math.max(...facts.leanInvariants.map((i) => i.theorems));
  const rows = facts.leanInvariants
    .map((i) => {
      const name = INVARIANT_SHORT[i.name] ?? i.name;
      return `<li><span class="lv-name">${escape(name)}</span><span class="lv-bar"><i style="--w:${(i.theorems / max).toFixed(3)}"></i></span><b>${i.theorems}</b><span class="lv-st" data-st="${i.status}">${i.status === "fully_proven" ? "proved" : escape(i.status)}</span></li>`;
    })
    .join("");
  return section({
    id: "model",
    eyebrow: "Lean 4",
    title: "The rules, *machine-checked*.",
    kicker: `Regions, tasks, obligations and every transition between them, written down in Lean ${facts.leanVersion}: ${facts.leanTheorems} theorems${
      facts.leanSorry === 0 ? ", not one `sorry`" : ""
    }, each of the ${facts.leanInvariants.length} core invariants linked to the theorems that prove it. The lab's oracles check the same rules on every run.`,
    layout: "split",
    body: figure({
      name: "lean",
      kind: "record",
      todo: `The ${facts.leanInvariants.length} invariants, by the theorems linked to each`,
      className: "fig-lean",
      body: `<ol class="lv">${rows}</ol>`,
      note: "Counted from `formal/lean/` when this page was built.",
    }),
  });
}

function conformance() {
  const items: [string, string, string][] = [
    [`${facts.fmt(facts.tla.states)}`, "states, 0 violations", `TLC model-checked the TLA+ specification of tasks, regions and obligations and found ${facts.tla.violations === 0 ? "no violation" : `${facts.tla.violations} violations`} of its ${facts.tla.invariants.length} invariants: ${facts.tla.invariants.join(", ")}.`],
    [`${facts.h2spec.passed}/${facts.h2spec.total}`, "h2spec, strict", `The independent HTTP/2 conformance suite, version ${facts.h2spec.version}, against the native listener: every case passed, none skipped.`],
    [String(facts.conformanceModules), "conformance modules", "Suites registered against the specs they implement: HTTP/1.1 (RFC 9112), HTTP/3 (9114), HPACK (7541), WebSocket (6455), TLS 1.3 (8446), QUIC (9000), RaptorQ (6330) and more."],
  ];
  if (facts.tla.violations !== 0) throw Error("proof: the TLA+ run reports violations; the card says none");
  return section({
    id: "conformance",
    eyebrow: "Conformance",
    title: "Held to *outside* tests.",
    kicker: "A model checker over the specification, and the standard suites for every protocol in the box.",
    body: `<ul class="tally">${items.map(([n, label, what]) => `<li class="reveal"><b>${n}</b><strong>${escape(label)}</strong><p>${copy(what)}</p></li>`).join("")}</ul>`,
  });
}

function tests() {
  const forbid = facts.forbidUnsafe.map((c) => `\`${c}\``).join(", ");
  return section({
    id: "tests",
    eyebrow: "Tests and fuzzing",
    title: "Tested at *every* layer.",
    kicker: "Unit, integration, metamorphic and golden tests, structure-aware fuzzers, and a ledger for every `unsafe` block.",
    body: figure({
      name: "tests",
      kind: "record",
      todo: "What the repository holds",
      className: "fig-tests",
      body: `<dl class="counts">
<div><dt>Test functions</dt><dd>${facts.fmt(facts.tests)}</dd><p>Unit tests inside the modules, integration suites, metamorphic and golden tests.</p></div>
<div><dt>Fuzz targets</dt><dd>${facts.fmt(facts.fuzzTargets)}</dd><p>Structure-aware fuzzers for parsers, codecs, protocols and state machines.</p></div>
<div><dt>Unsafe boundaries</dt><dd>${facts.unsafeLedger.rows}</dd><p>The main crate denies <code>unsafe</code>. Every exception in the workspace (${facts.fmt(facts.unsafeLedger.operations)} operations: reactor FFI, SIMD, OS calls, test harnesses) is in a ledger with its safety argument.</p></div>
<div><dt>Error codes</dt><dd>${facts.errorCodes}</dd><p>Stable <code>ASUP-E…</code> codes, each with a page that says what went wrong and what to do.</p></div>
</dl>`,
      note: `${forbid} forbid \`unsafe\` outright. Counts from ${facts.head} (${facts.headDate}).`,
    }),
  });
}

/* ---------- The mathematics inside ---------- */
/** Small drawings, 64 × 40, in the card's colour (currentColor). */
const GLYPH: Record<string, string> = {
  trace: `<path d="M32 4 52 20 32 36 12 20Z"/><circle cx="32" cy="4" r="2.5"/><circle cx="52" cy="20" r="2.5"/><circle cx="12" cy="20" r="2.5"/><circle cx="32" cy="36" r="2.5"/>`,
  race: `<path d="M8 8 56 32M8 32 56 8"/><circle cx="32" cy="20" r="4"/>`,
  eprocess: `<path d="M4 34 14 30 22 32 30 24 38 26 46 14 56 6" class="g-strong"/><path d="M4 10h56" stroke-dasharray="3 3"/>`,
  conformal: `<path d="M4 26C20 14 40 30 60 16M4 34C20 22 40 38 60 24"/><circle cx="44" cy="8" r="3" class="g-fill"/>`,
  spectral: `<circle cx="10" cy="20" r="3"/><circle cx="26" cy="8" r="3"/><circle cx="26" cy="32" r="3"/><circle cx="42" cy="20" r="3"/><circle cx="56" cy="20" r="3"/><path d="M10 20 26 8 42 20 26 32Z M42 20h14"/>`,
  drain: `<path d="M4 6C16 6 18 30 30 32S50 34 60 34" class="g-strong"/><path d="M4 18C16 18 22 34 60 36" stroke-dasharray="2 3"/>`,
  homology: `<path d="M8 6h24v14H8ZM32 6h24v14H32ZM8 20h24v14H8Z"/><path d="M32 20h24v14H32Z" stroke-dasharray="3 3"/>`,
  geodesic: `<path d="M4 30 14 10 24 30 34 10 44 30" stroke-dasharray="2 3"/><path d="M4 30C24 22 40 16 60 8" class="g-strong"/>`,
  sheaf: `<circle cx="22" cy="16" r="11"/><circle cx="42" cy="16" r="11"/><circle cx="32" cy="28" r="11"/>`,
  evidence: `<path d="M32 4v32M12 12h40"/><path d="M12 12 6 26h12ZM52 12l-6 10h12Z"/>`,
  tla: `<rect x="14" y="6" width="36" height="28" rx="5"/><path d="m22 20 7 7 13-14" class="g-strong"/>`,
  laws: `<path d="M8 32h48M14 32V20M26 32V12M38 32V16M50 32V6"/><path d="M14 20 26 12 38 16 50 6" class="g-strong"/>`,
};

function maths() {
  const cards: [glyph: string, name: string, math: string, what: string, file: string][] = [
    ["trace", "Trace equivalence", "Mazurkiewicz traces · Foata normal form", "Schedules that differ only in independent steps are one run. The explorer counts classes, not orderings.", "src/lab/explorer.rs"],
    ["race", "Race detection", "vector clocks · happens-before", "Finds the conflicting steps worth reordering, so exploration goes after truly different behaviour.", "src/trace/dpor.rs"],
    ["eprocess", "Anytime-valid monitoring", "e-processes · Ville's inequality", "Check an invariant after every run, across any number of seeds, and stop the moment the evidence is in, with false alarms still bounded.", "src/lab/oracle/eprocess.rs"],
    ["conformal", "Conformal calibration", "split conformal · distribution-free", "Flags seeds whose metrics fall outside a calibrated prediction set, even when no invariant failed.", "src/lab/conformal.rs"],
    ["spectral", "Spectral early warning", "Fiedler value · Cheeger bound", "Watches the live wait-for graph's connectivity and warns as it degrades, before anything stalls.", "src/observability/spectral_health.rs"],
    ["drain", "Drain certificates", "Azuma · Freedman martingale bounds", "Reads a cancel's drain as warmup, rapid drain, slow tail or stalled, with confidence bounds instead of a timeout guess.", "src/cancel/progress_certificate.rs"],
    ["homology", "Topological search", "persistent homology over GF(2)", "Scores schedules by the scheduling freedom in their commutation complex, so rare interleavings surface sooner.", "src/trace/gf2.rs"],
    ["geodesic", "Canonical traces", "A* over linear extensions", "Rewrites a trace into the valid order with the fewest owner switches: smaller, canonical, easy to diff and replay.", "src/trace/geodesic.rs"],
    ["sheaf", "Sheaf-checked sagas", "sheaf gluing obstructions", "Catches split-brain saga states that every pairwise conflict check lets through.", "src/trace/distributed/sheaf.rs"],
    ["evidence", "Evidence ledgers", "Bayes factors", "Explains, term by term, why the lab believes a run leaked, or closed clean.", "src/lab/oracle/evidence.rs"],
    ["tla", "TLA+ export", "TLC model checking", "Exports a real run's trace as a TLA+ behaviour, and TLC checks it for orphans, leaks and quiescence.", "src/trace/tla_export.rs"],
    ["laws", "Combinator laws", "severity lattices · budget semirings", "Race, join and timeout laws on paper, and a rewrite engine guarded by cancel-safety and obligation-safety analyses.", "src/combinator/laws.rs"],
  ];
  // Every card names a file at the release tag; the build stops if one is gone.
  for (const [, name, , , file] of cards) if (!facts.atRelease(file)) throw Error(`proof: ${name} cites ${file}, which the release doesn't have`);
  return section({
    id: "maths",
    eyebrow: "Under the hood",
    title: "The mathematics *inside*.",
    kicker: "Schedule search, monitoring and diagnostics built on serious mathematics, each one in the source tree and switched on where it pays.",
    body: `<ul class="maths">${cards
      .map(
        ([glyph, name, math, what, file]) =>
          `<li class="reveal"><svg viewBox="0 0 64 40" aria-hidden="true">${GLYPH[glyph]}</svg><h4>${escape(name)}</h4><p class="m-math">${escape(math)}</p><p>${copy(what)}</p><code>${escape(file)}</code></li>`,
      )
      .join("")}</ul>`,
  });
}

export const proof = {
  chapter,
  render: () => [chapterOpen(chapter), model(), conformance(), maths(), tests(), chapterClose].join("\n"),
};
