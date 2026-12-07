/** Chapter 6: what is checked, by what, and where each check stops; and what the guarantees cost. */
import * as facts from "../facts";
import { escape, repo } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, section, type Chapter } from "../parts";

const chapter: Chapter = {
  id: "proof",
  label: "Proof",
  short: "Proof",
  colour: "#4ade80",
  title: "Checked, *not just claimed*.",
  thesis:
    "A Lean model of the runtime's rules, a TLA+ specification run through a model checker, conformance suites run against outside tools, hundreds of fuzz targets and a ledger for every `unsafe` block. Each one covers something specific; here is what, and where it stops.",
  sections: [
    ["model", "The model"],
    ["conformance", "Conformance"],
    ["tests", "Tests and unsafe code"],
    ["cost", "What it costs"],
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
    kicker: `The runtime's small-step semantics are written down in Lean ${facts.leanVersion}: regions, tasks, obligations and every transition between them. The model holds ${facts.leanTheorems} theorems${
      facts.leanSorry === 0 ? ", none left as `sorry`" : ` (${facts.leanSorry} \`sorry\` still open)`
    }, and the project's inventory links each of its ${facts.leanInvariants.length} invariants to the theorems that prove it.`,
    layout: "split",
    body: figure({
      name: "lean",
      kind: "record",
      todo: `The ${facts.leanInvariants.length} invariants, by the theorems linked to each`,
      className: "fig-lean",
      body: `<ol class="lv">${rows}</ol>`,
      note: `This is a proof about the model, not about the Rust code: the runtime is checked against the same rules by the lab's oracles and by tests, not by refinement proof. Some of the theorems are known to be weak, and the project tracks them. Read from \`formal/lean/\` when this page was built.`,
    }),
  });
}

function conformance() {
  const items: [string, string, string][] = [
    [`${facts.fmt(facts.tla.states)}`, "distinct states", `TLC model-checked the TLA+ specification of tasks, regions and obligations: ${facts.tla.violations} violations of ${facts.tla.invariants.length} invariants (${facts.tla.invariants.join(", ")}). Safety only, in a bounded model: ${facts.tla.bound.tasks} tasks, ${facts.tla.bound.regions} regions, ${facts.tla.bound.obligations} obligation${facts.tla.bound.obligations === 1 ? "" : "s"}.`],
    [`${facts.h2spec.passed}/${facts.h2spec.total}`, "h2spec, strict", `The independent HTTP/2 conformance suite, version ${facts.h2spec.version}, against the native listener on ${facts.h2spec.date}, with no skips.`],
    [String(facts.conformanceModules), "conformance modules", "Suites registered against the specs they implement: HTTP/1.1 (RFC 9112), HTTP/3 (9114), HPACK (7541), WebSocket (6455), TLS 1.3 (8446), QUIC (9000) and RaptorQ (6330), among others."],
  ];
  return section({
    id: "conformance",
    eyebrow: "Conformance",
    title: "Held to *outside* tests.",
    kicker: "Some checks are only worth something if somebody else wrote them: a model checker that visits every reachable state of a small model of the specification, and protocol suites the project doesn't control.",
    body: `<ul class="tally">${items.map(([n, label, what]) => `<li class="reveal"><b>${n}</b><strong>${escape(label)}</strong><p>${copy(what)}</p></li>`).join("")}</ul>`,
  });
}

function tests() {
  const forbid = facts.forbidUnsafe.map((c) => `\`${c}\``).join(", ");
  return section({
    id: "tests",
    eyebrow: "Tests and unsafe code",
    title: "Tested at *every* layer.",
    kicker: "Counts read from the source tree when this page was built. They count what exists, not a test run.",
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

/** A no-break space, written by its code so the source shows it. */
const NBSP = String.fromCharCode(0xa0);

function cost() {
  const b = facts.bench;
  // On a phone each row becomes a block (see .bench in home.css), each value under its column's name; the
  // explicit roles keep it a table for a screen reader, which Safari forgets once a table is restyled. A
  // number keeps its unit on its line ("4.4–10.7 µs", "29–42 K").
  const value = (s: string) => escape(s).replace(/(\d) ([µμ]s|ns|ms|K|M)(?=\s|\/|$)/g, `$1${NBSP}$2`);
  const table = (rows: facts.BenchRow[], head: [string, string, string, string]) =>
    `<table class="bench" role="table"><thead role="rowgroup"><tr role="row">${head.map((h) => `<th scope="col" role="columnheader">${escape(h)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows
      .map(
        (r) =>
          `<tr role="row"><th scope="row" role="rowheader">${escape(r.what)}</th><td role="cell" data-label="${escape(head[1])}">${value(r.ours)}</td><td role="cell" data-label="${escape(head[2])}">${value(r.theirs)}</td><td role="cell" data-label="${escape(head[3])}"><b>${value(r.ratio)}</b></td></tr>`,
      )
      .join("")}</tbody></table>`;
  return section({
    id: "cost",
    eyebrow: "Measured against tokio",
    title: "What the guarantees *cost*.",
    kicker:
      "Every task gets a region membership, a cancel state machine and a result channel, and permits are tracked as obligations. That bookkeeping costs time per task, and the project measures it against tokio in the same process and publishes the result.",
    body: figure({
      name: "cost",
      kind: "record",
      todo: "Per operation, both runtimes in one process",
      className: "fig-cost",
      body: `${table(b.micro, ["Operation", "asupersync", "tokio", "Ratio"])}${table(b.server, ["Workload", "asupersync", "tokio", "tokio is faster by"])}`,
      foot: `<ul class="fkey">${footItem("µs", "Per task", "A few microseconds per spawn is small next to network and disk latency, and large for millions of tiny tasks a second.")}${footItem("⇉", "Fan-out", "For fine-grained fan-out inside a task, `fiber::scope` costs about what a tokio task does.")}${footItem("✓", "Method", `p50 at n = 1,000 on three shared hosts, ${b.date}, commit \`${b.commit}\`. Reproduce with \`benches/runtime_vs_tokio.rs\`.`)}</ul>`,
    }),
    more: ["The full method", `${repo}#measured-against-tokio`],
  });
}

export const proof = {
  chapter,
  render: () => [chapterOpen(chapter), model(), conformance(), tests(), cost(), chapterClose].join("\n"),
};
