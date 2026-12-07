/** Chapter 5: Spork, OTP's actors, GenServers and supervisors on regions and obligations; and the messaging clients. */
import { codebox } from "../code";
import { snippet } from "../engine-code";
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, section, seg, sized, type Chapter } from "../parts";
import { ACTORS, ACTOR_CLIENTS, ACTOR_CRASHES, SUPERVISE, type ActorsRun, type SuperviseRun } from "../scenes";
import { ACTORS_SAY, SUPERVISE_SAY, actorsChart, actorsLanes, actorsStats, generations } from "../views";

const chapter: Chapter = {
  id: "actors",
  label: "Actors",
  short: "Actors",
  colour: "#ff7eb6",
  title: "OTP's playbook, *Rust's guarantees*.",
  thesis: "Actors, GenServers, supervisors, links and monitors, built on regions and obligations: an actor can't outlive its region, a call's reply can't be forgotten, and a crash replays from its seed.",
  sections: [
    ["spork", "Every OTP idea, stronger"],
    ["genserver", "A GenServer, live"],
    ["supervision", "Supervisors that restart"],
    ["messaging", "Brokers, cancel-correct"],
  ],
};

export interface ActorsInput {
  /** The GenServer figure's run, and every run its controls can ask for (for room). */
  actors: ActorsRun;
  actorsRoom: ActorsRun[];
  /** The run the supervisor figure opens on, the one-for-all run, and every run its controls can ask for (for room). */
  supervise: { one_for_one: SuperviseRun; one_for_all: SuperviseRun; room: SuperviseRun[] };
}

/** The first ```ignore example in a module's doc comment, as released. */
function docExample(path: string) {
  const lines = facts.atRelease(path).split("\n");
  const open = lines.findIndex((l) => /^\/\/!\s*```(ignore|rust)?\s*$/.test(l));
  const close = lines.findIndex((l, i) => i > open && /^\/\/!\s*```\s*$/.test(l));
  if (open < 0 || close < 0) throw Error(`actors: ${path} has no doc example`);
  return lines
    .slice(open + 1, close)
    .map((l) => l.replace(/^\/\/! ?/, ""))
    .join("\n");
}

/* ---------- Spork: the OTP mapping ---------- */
function spork() {
  const rows: [otp: string, ours: string, gain: string][] = [
    ["Process", "A region-owned actor with a bounded mailbox", "It can't outlive its region, so it can't be orphaned."],
    ["GenServer", "`call`, `cast` and `info`, typed", "A call's reply is an obligation: forget to answer and the lab names it."],
    ["Supervisor", "A compiled restart topology over regions", "One-for-one, one-for-all or rest-for-one, with intensity, backoff and drain."],
    ["Link", "Failure propagation between siblings", "Deterministic: the same crash travels the same way on every replay."],
    ["Monitor", "`DOWN` notifications without coupling", "Observe a peer's exit without dying with it."],
    ["Registry", "Names as leases: reserve, then commit or abort", "A name is never left half-registered."],
    ["Application", "`AppSpec` to `AppHandle`", "Stopping it cancels the root, drains, finalizes and reaches quiescence."],
  ];
  return section({
    id: "spork",
    eyebrow: "Spork",
    title: "Every OTP idea, *stronger*.",
    kicker: "Erlang's supervision model, rebuilt on asupersync's kernel guarantees, and replayable: run an actor system in the lab and every crash, restart and message happens the same way twice.",
    body: figure({
      name: "spork",
      todo: "OTP's concepts, and what each becomes in Spork",
      className: "fig-spork",
      body: `<ol class="otp">${rows
        .map(([otp, ours, gain]) => `<li class="reveal"><span class="otp-from">${escape(otp)}</span><span class="otp-to"><b>${copy(ours)}</b><span>${copy(gain)}</span></span></li>`)
        .join("")}</ol>`,
      note: "`examples/spork_minimal_supervised_app.rs` in the repository is a complete supervised application.",
    }),
  });
}

/* ---------- A GenServer, live ---------- */
function genserver(o: ActorsInput) {
  const run = o.actors;
  return section({
    id: "genserver",
    eyebrow: "GenServer, live",
    title: "A crash, and *a clean recovery*.",
    kicker: "A ledger GenServer under a supervisor, clients calling and casting, a monitor watching. Make it crash mid-run: the supervisor restarts it, the call in flight gets an error instead of a hang, and every reply obligation is accounted for.",
    body: figure({
      name: "actors",
      kind: "live",
      todo: "A supervised GenServer and its callers. Choose when it crashes",
      className: "fig-actors",
      body: `<div class="ac-ctl"><div><p class="micro" aria-hidden="true">The ledger crashes</p>${seg("crash", "When the ledger crashes", ACTOR_CRASHES.map(([v, t]) => [String(v), t]), String(ACTORS.crash_at))}</div><div><p class="micro" aria-hidden="true">Clients</p>${seg(
        "clients",
        "Clients",
        ACTOR_CLIENTS.map((n) => [String(n), String(n)]),
        String(ACTORS.clients),
      )}</div></div>
<div class="ac-grid"><ol class="ac-lanes" data-out="lanes" style="--rows:${run.lanes.length}">${actorsLanes(run)}</ol><div class="ac-plot" data-out="chart" role="img" aria-label="${ACTORS_SAY.label(run)}">${actorsChart(run)}</div><dl class="ac-stats" data-out="stats">${actorsStats(run)}</dl></div>
${sized({ className: "ac-say", attrs: 'data-out="say" aria-live="polite"' }, ACTORS_SAY.done(run, null), [...o.actorsRoom.map((r) => ACTORS_SAY.done(r, 88.8)), ACTORS_SAY.running, ACTORS_SAY.failed("The engine's worker stopped: a long reason that wraps.")])}
${(() => {
  // The engine's code in two boxes, the server and a client, so neither is too tall to read without scrolling.
  const code = snippet("actors");
  const at = code.indexOf("async fn ledger_client");
  if (at < 0) throw Error("actors: the engine's actors snippet has no ledger_client");
  return `<div class="ac-code">${codebox({ label: "the ledger, as it ran", source: code.slice(0, at).trimEnd(), lang: "rust", copy: false })}${codebox({ label: "a client, as it ran", source: code.slice(at), lang: "rust", copy: false })}</div>`;
})()}`,
      note: "A real `GenServer` under a `ManagedSupervisor`, one-for-one with a 20 ms backoff, and a real monitor. On the crash, the ledger aborts the reply it owes and stops; the next generation starts from a zero balance, and the callers retry.",
      foot: `<ul class="fkey">${footItem('<i class="sw sw-acall"></i>', "Call", "A request; its reply is an obligation the runtime tracks.")}${footItem('<i class="sw sw-areply"></i>', "Reply", "The obligation committed.")}${footItem('<i class="sw sw-acast"></i>', "Cast", "Fire and forget.")}${footItem('<i class="sw sw-aerr"></i>', "Crash, error", "The server fails; the caller in flight gets an error, and its obligation is aborted, not leaked.")}${footItem('<i class="sw sw-adown"></i>', "DOWN, restart", "The monitor is told; the supervisor starts a new generation.")}</ul>`,
    }),
  });
}

/* ---------- Supervision ---------- */
function supervision(o: ActorsInput) {
  const run = o.supervise.one_for_one;
  return section({
    id: "supervision",
    eyebrow: "Supervision trees",
    title: "Supervisors that *really restart*.",
    kicker: "A child fails; its supervisor cancels what must go with it, drains it, and starts it again under a restart limit and backoff. Pick the policy and watch the real `ManagedSupervisor` do it.",
    body: figure({
      name: "supervise",
      kind: "live",
      todo: "A flaky child fails; pick the policy",
      className: "fig-supervise",
      body: `<div class="sv-ctl">${seg("policy", "Policy", [["one_for_one", "One for one"], ["one_for_all", "One for all"]], SUPERVISE.policy)}${seg("failures", "Failures", [["1", "1 failure"], ["2", "2"], ["5", "5"]], String(SUPERVISE.failures))}</div>
<ol class="sv" data-out="rows">${generations(run)}</ol>
${sized({ className: "sv-say", attrs: 'data-out="say" aria-live="polite"' }, SUPERVISE_SAY.done(run, null), [
  ...o.supervise.room.map((r) => SUPERVISE_SAY.done(r, 88.8)),
  SUPERVISE_SAY.running,
  SUPERVISE_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-gok"></i>', "Ran to the end", "A generation that finished its work.")}${footItem('<i class="sw sw-gfail"></i>', "Failed", "Returned an error; the supervisor restarts it after a 50 ms backoff, up to 3 times in 60 s.")}${footItem('<i class="sw sw-gcxl"></i>', "Restarted with it", "Under one-for-all, a sibling cancelled and drained so the group restarts together.")}</ul>`,
      note: "A real `ManagedSupervisor` from `SupervisorBuilder`, restarting on virtual time.",
    }),
  });
}

/* ---------- Messaging ---------- */
function messaging() {
  const cards: [name: string, badge: string, points: string[]][] = [
    ["Redis", "RESP, pure Rust", ["Commands take `&Cx`: a cancel or a deadline ends a read or write parked on the server.", "An interrupted connection is discarded, never handed back to the pool half-read."]],
    ["NATS", "pure Rust", ["The NATS protocol in pure Rust: publish, subscribe with wildcards, and request/reply, with headers.", "A subscription dropped without an unsubscribe is unsubscribed for you."]],
    ["JetStream", "durable streams", ["Durable streams, pull and push consumers, deduplication.", "Exactly-once processing with explicit ack and nack."]],
    ["Kafka", "transactions", ["A transactional producer on rdkafka with exactly-once semantics; a cancel aborts an uncommitted transaction.","A consumer whose offset commits are explicit and budget-aware, and whose close wakes every waiting poll."]],
  ];
  return section({
    id: "messaging",
    eyebrow: "Messaging",
    title: "The brokers, *cancel-correct*.",
    kicker: "Redis, NATS with JetStream, and Kafka, each spoken through `Cx`: a cancel ends a call that is waiting on the broker, and nothing is left holding a half-used connection.",
    body: `<ul class="msg">${cards
      .map(
        ([name, badge, points]) =>
          `<li class="reveal"><header><h4>${escape(name)}</h4><span class="pstat">${escape(badge)}</span></header><ul>${points.map((p) => `<li>${copy(p)}</li>`).join("")}</ul></li>`,
      )
      .join("")}</ul>
${figure({
  name: "jetstream-code",
  todo: "JetStream: a stream, a publish with acknowledgement, a consumer",
  body: codebox({ label: "src/messaging/jetstream.rs", source: docExample("src/messaging/jetstream.rs"), lang: "rust", copy: false }),
  note: "From the module's documentation at the release tag. Every call takes the task's `cx`.",
})}`,
  });
}

export const actors = {
  chapter,
  render: (o: ActorsInput) => [chapterOpen(chapter), spork(), genserver(o), supervision(o), messaging(), chapterClose].join("\n"),
};
