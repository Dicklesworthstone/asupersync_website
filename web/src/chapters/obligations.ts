/** Chapter 3: obligations (two-phase effects the runtime counts) and capabilities. */
import { codebox } from "../code";
import { atRelease, between, obligationKinds } from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, figure, footItem, section, seg, sized, type Chapter } from "../parts";
import { type LeakRun, type LeakVariant } from "../scenes";
import { snippet } from "../engine-code";
import { LEAK_SAY, oracleList } from "../views";

const chapter: Chapter = {
  id: "obligations",
  label: "Obligations",
  short: "Obligations",
  colour: "#a98bff",
  title: "Nothing left *half-done*.",
  thesis:
    "A send permit, a lease, a transaction: work that has to end in a commit or an abort is an obligation, and the runtime counts every one. Cancel in the middle and it is aborted cleanly. Forget one and the region can't close quietly: the lab names the obligation, its kind and the task that dropped it.",
  sections: [
    ["two-phase", "Reserve, then commit"],
    ["leak", "One forgotten line"],
    ["capabilities", "Effects need permission"],
  ],
};

export interface ObligationsInput {
  leak: Record<LeakVariant, LeakRun>;
}

const KIND_SAY: Record<string, string> = {
  SendPermit: "a reserved slot in a channel",
  Ack: "a message that must be acknowledged",
  Lease: "a lease on a resource",
  IoOp: "an I/O operation in flight",
  SemaphorePermit: "a semaphore permit",
  Transaction: "a database transaction",
};

function twoPhase() {
  for (const k of obligationKinds) if (!KIND_SAY[k]) throw Error(`obligations: ObligationKind::${k} has no description`);
  return section({
    id: "two-phase",
    eyebrow: "Two-phase effects",
    title: "Reserve, *then* commit.",
    kicker:
      "A send is split in two. `reserve` waits for room and can be cancelled at no cost; it returns a permit, and the permit is an obligation. `send` commits it, and can't block. Dropping the permit aborts it. A cancel can land between the two and lose nothing.",
    layout: "split",
    body: figure({
      name: "two-phase",
      todo: "One send, in two steps",
      body: `${codebox({ label: "examples/onramp_level3.rs", source: between(atRelease("examples/onramp_level3.rs"), "let (tx, mut rx)", "assert_eq!(rx.recv"), lang: "rust", copy: false })}
<ol class="phases"><li><b>reserve</b><span>waits for room in the channel; cancel-safe</span></li><li><b>hold</b><span>the permit is an open obligation the region counts</span></li><li><b>commit or abort</b><span><code>send</code> commits; drop or cancel aborts</span></li></ol>
<ul class="okinds">${obligationKinds.map((k) => `<li><code>${k}</code><span>${escape(KIND_SAY[k]!)}</span></li>`).join("")}</ul>`,
      note: "Each kind above is an `ObligationKind` in `src/record/obligation.rs`. A region can't report quiescence while one is open; on the production runtime an unresolved one panics by default.",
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
    kicker:
      "A worker holds a lease when its region is cancelled. The correct cleanup aborts the lease; the buggy one returns without it. Both compile, and both run to the end. The lab runtime tells them apart: switch the line off and run it.",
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
      note: "The code above is the scenario the page's engine runs, in `LabRuntime` with leak panics switched to reports. The first eight of the run's oracle verdicts are shown, failures first.",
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
    kicker:
      "`Cx` carries its capabilities in its type, `Cx<CapSet<SPAWN, TIME, RANDOM, IO, REMOTE>>`. Code handed a narrowed context can't spawn, sleep or touch the network unless the context allows it, and narrowing is one way. Since 0.6.0, an I/O call from a task whose context lacks `IO` is refused with `ASUP-E009`.",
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
  render: (o: ObligationsInput) => [chapterOpen(chapter), twoPhase(), leak(o), capabilities(), chapterClose].join("\n"),
};
