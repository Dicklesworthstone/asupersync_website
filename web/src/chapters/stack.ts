/** Chapter 5: the whole stack, first-party: what's inside, how far each part has come, and supervision. */
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, icon, section, seg, sized, type Chapter } from "../parts";
import { SUPERVISE, type SuperviseRun } from "../scenes";
import { SUPERVISE_SAY, generations } from "../views";

const chapter: Chapter = {
  id: "stack",
  label: "The stack",
  short: "Stack",
  colour: "#4fd6ff",
  title: "A whole runtime, *built in*.",
  thesis:
    "Networking, HTTP/1.1, HTTP/2 and HTTP/3, gRPC, WebSockets, TLS, databases, messaging, telemetry and OTP-style supervision, all written against the same `Cx`, regions and cancel protocol. There is no tokio in the default build.",
  sections: [
    ["inside", "What's inside"],
    ["protocols", "Protocols"],
    ["coverage", "Where each part stands"],
    ["supervision", "Supervision trees"],
  ],
};

export interface StackInput {
  /** The run the figure opens on, the one-for-all run, and every run its controls can ask for (for room). */
  supervise: { one_for_one: SuperviseRun; one_for_all: SuperviseRun; room: SuperviseRun[] };
}

/* ---------- What's inside: src/ as a map ---------- */
type Tile = { x: number; y: number; w: number; h: number; i: number };
/** The squarified treemap layout (Bruls, Huizing and van Wijk): tiles as close to square as the order allows. */
export function squarify(sizes: number[], w: number, h: number): Tile[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  const areas = sizes.map((s) => (s * w * h) / total);
  const tiles: Tile[] = [];
  let x = 0,
    y = 0,
    cw = w,
    ch = h;
  let row: number[] = [];
  const worst = (r: number[], side: number) => {
    const sum = r.reduce((a, b) => a + b, 0);
    return Math.max((side * side * Math.max(...r)) / (sum * sum), (sum * sum) / (side * side * Math.min(...r)));
  };
  const lay = (r: number[], start: number) => {
    const sum = r.reduce((a, b) => a + b, 0);
    if (cw >= ch) {
      const rw = sum / ch;
      let yy = y;
      r.forEach((a, k) => {
        tiles.push({ x, y: yy, w: rw, h: a / rw, i: start + k });
        yy += a / rw;
      });
      x += rw;
      cw -= rw;
    } else {
      const rh = sum / cw;
      let xx = x;
      r.forEach((a, k) => {
        tiles.push({ x: xx, y, w: a / rh, h: rh, i: start + k });
        xx += a / rh;
      });
      y += rh;
      ch -= rh;
    }
  };
  let start = 0;
  for (let k = 0; k < areas.length; k++) {
    const a = areas[k]!;
    const side = Math.min(cw, ch);
    if (!row.length || worst([...row, a], side) <= worst(row, side)) row.push(a);
    else {
      lay(row, start);
      start = k;
      row = [a];
    }
  }
  if (row.length) lay(row, start);
  return tiles;
}

const GROUPS: [group: string, label: string, modules: string[]][] = [
  ["core", "Runtime core", "runtime cx combinator channel obligation types sync time cancel record plan stream future epoch error config util session typed migration lib prelude".split(" ")],
  ["net", "Network and protocols", "net http grpc web transport service tls codec bytes server compression io".split(" ")],
  ["lab", "Lab and verification", "lab trace conformance evidence evidence_sink audit security".split(" ")],
  ["data", "Data and the OS", "database messaging fs process signal".split(" ")],
  ["dist", "Distribution and transfer", "distributed remote raptorq atp encoding decoding".split(" ")],
  ["otp", "Actors and supervision", "supervision spork app gen_server actor monitor link".split(" ")],
  ["ops", "Tools and telemetry", "observability cli bin console tracing_compat agent_swarm adapter_certification".split(" ")],
];
/** The map's sizes: tier, px per unit across, px per unit down, px per letter of a label (see `inside`). */
const TIERS = [
  ["d", 6.1, 6.1, 6.8],
  ["t", 3.3, 3.3, 5.6],
  ["p", 1.8, 2.5, 5.4],
] as const;
/** Modules that hold the crate's own test harnesses, not the runtime. */
const harness = (name: string) => /test|mutation|e2e|ndjson/.test(name);
const groupOf = (name: string) => GROUPS.find(([, , ms]) => ms.includes(name))?.[0];

function inside() {
  const shown = facts.modules.filter((m) => !harness(m.name));
  const missing = shown.filter((m) => !groupOf(m.name)).map((m) => m.name);
  if (missing.length) throw Error(`stack: no group for src/${missing.join(", src/")}; add them to GROUPS`);
  const W = 160,
    H = 100;
  const tiles = squarify(
    shown.map((m) => m.lines),
    W,
    H,
  );
  const total = shown.reduce((s, m) => s + m.lines, 0);
  const cells = tiles
    .map((t) => {
      const m = shown[t.i]!;
      // A name shows only where its tile holds it whole at the size the map is drawn (TIERS, each the
      // narrowest screen of its range). Elsewhere the tile keeps its title.
      const hide = TIERS.filter(([, across, down, letter]) => t.w * across < m.name.length * letter + 14 || t.h * down < 16)
        .map(([tier]) => ` hide-${tier}`)
        .join("");
      // The larger label, with the line count under it, only on a wide screen and where that fits too.
      const big = !hide.includes("hide-d") && t.w * t.h > 220 && t.w * 6.2 >= m.name.length * 9.8 + 14;
      return `<li class="tm g-${groupOf(m.name)}${hide}${big ? " big" : ""}" style="left:${((t.x / W) * 100).toFixed(3)}%;top:${((t.y / H) * 100).toFixed(3)}%;width:${((t.w / W) * 100).toFixed(3)}%;height:${((t.h / H) * 100).toFixed(3)}%" title="src/${m.name}: ${facts.fmt(m.lines)} lines"><span>${m.name}</span>${big ? `<small>${facts.fmt(m.lines)}</small>` : ""}</li>`;
    })
    .join("");
  const legend = GROUPS.map(([g, label, ms]) => {
    const lines = shown.filter((m) => ms.includes(m.name)).reduce((s, m) => s + m.lines, 0);
    return `<li><i class="sw g-${g}"></i>${escape(label)} <b>${Math.round((lines / total) * 100)}%</b></li>`;
  }).join("");
  return section({
    id: "inside",
    eyebrow: "One crate, first-party",
    title: "What's *inside*.",
    kicker: `The \`asupersync\` crate's \`src/\`, ${facts.fmt(total)} lines across ${shown.length} modules (test harness modules left out), drawn to scale. Each part speaks \`Cx\` and lives in a region, so cancel and shutdown reach the HTTP handler and the database call the same way.`,
    body: figure({
      name: "inside",
      kind: "record",
      todo: "Every module of the crate, by lines of code",
      className: "fig-inside",
      body: `<ol class="tmap" aria-label="Modules of the crate by size">${cells}</ol><ul class="tm-key">${legend}</ul>`,
      note: `Read from the repository when this page was built (${facts.head}, ${facts.headDate}), counting each module's source files and leaving out files of tests. Around it: ${facts.published} crates on crates.io, ${facts.examples} examples, ${facts.features} cargo features and ${facts.errorCodes} documented error codes.`,
    }),
  });
}

/* ---------- Protocols ---------- */
function protocols() {
  const cards: [string, string, string][] = [
    ["HTTP/1.1 and HTTP/2", `One listener speaks both, chosen by ALPN or preface. The native HTTP/2 listener passed all ${facts.h2spec.total} cases of h2spec ${facts.h2spec.version} in strict mode. The client adds CONNECT proxy tunnels and gzip and Brotli decoding.`, "Built in"],
    ["QUIC and HTTP/3", "A native QUIC stack, with no quinn: every RFC 9000 frame type, key updates, Retry integrity. An HTTP/3 listener serves authenticated peers over real UDP, and 0.7 adds CONNECT tunnels on the client.", "Feature-gated"],
    ["gRPC", "All four call shapes, health, reflection, gRPC-Web and load balancing over endpoint sets. Since 0.7 each unary call runs in its own child region and drains before it answers.", "Built in"],
    ["WebSocket", "RFC 6455 over HTTP/1.1, and over HTTP/2 with RFC 8441, with permessage-deflate. A connection belongs to the handler's region and closes with it.", "Built in"],
    ["Databases", "PostgreSQL over its wire protocol: SCRAM-SHA-256-PLUS, COPY, LISTEN/NOTIFY, and logical replication with streamed pgoutput. MySQL and SQLite beside it. Each cancels in the backend's own way: CancelRequest, KILL, interrupt.", "Feature-gated"],
    ["Telemetry", "Native OTLP export of metrics, traces and logs over gRPC or HTTP, with bounded queues and W3C trace-context propagation through web middleware and gRPC interceptors.", "Built in"],
    ["TLS", "rustls underneath, with the crypto provider selectable: `tls-ring`, or `tls-core` with no ring at all.", "Feature-gated"],
    ["Messaging", "Redis and NATS with JetStream, written against `Cx`, and a Kafka client over librdkafka. The project rates messaging early.", "In progress"],
  ];
  return section({
    id: "protocols",
    eyebrow: "Protocols",
    title: "The wire, *first-party*.",
    kicker:
      "The protocol stack is written for this runtime rather than adapted to it. A handler runs in a region, and what it starts there (a body stream, a query, an outgoing call) is cancelled and drained through the same protocol as any other task when the region closes.",
    body: `<ul class="protos">${cards
      .map(([name, what, status]) => `<li class="reveal"><h4>${escape(name)}</h4><p>${copy(what)}</p><span class="pstat" data-st="${status.split(" ")[0]!.toLowerCase()}">${escape(status)}</span></li>`)
      .join("")}</ul>
<a class="atp-card reveal" href="/atp/"><span class="micro">Also in the box</span><b>ATP: file transfer over RaptorQ fountain codes</b><span>Verified, resumable transfers over TCP, QUIC or RaptorQ-over-UDP, with the measurements against rsync, wins and losses.</span><i>${icon("right")}</i></a>`,
  });
}

/* ---------- Coverage ---------- */
function coverage() {
  const tone = (m: string) => (/mature/i.test(m) ? "mature" : /active/i.test(m) ? "active" : /early/i.test(m) ? "early" : "na");
  const rows = facts.coverage
    .map(
      (r) =>
        `<li><span class="cv-area">${escape(r.area)}</span><code class="cv-tokio">${escape(r.tokio)}</code><span class="cv-status">${escape(r.status)}</span><span class="cv-mat" data-m="${tone(r.maturity)}">${escape(r.maturity)}</span></li>`,
    )
    .join("");
  return section({
    id: "coverage",
    eyebrow: "Ecosystem map",
    title: "Where each part *stands*.",
    kicker:
      "The project's own map from the tokio ecosystem to its modules, with the maturity it claims for each. It is about capability coverage, not drop-in compatibility: the model, with `Cx`, regions and explicit cancellation, is different on purpose.",
    body: figure({
      name: "coverage",
      kind: "record",
      todo: "Each area of the tokio ecosystem, and asupersync's answer",
      className: "fig-coverage",
      body: `<div class="cv-head" aria-hidden="true"><span>Area</span><span>Typical tokio crates</span><span>Status</span><span>Maturity</span></div><ul class="cv">${rows}</ul>`,
      note: `From the "Tokio Ecosystem Coverage Map" in the ${facts.release.tag} README. Crates that need tokio's runtime itself stay behind an explicit boundary; \`asupersync-tokio-compat\` adapts hyper, tower and tokio-io traits, not the runtime.`,
    }),
  });
}

/* ---------- Supervision ---------- */
function supervision(o: StackInput) {
  const run = o.supervise.one_for_one;
  return section({
    id: "supervision",
    eyebrow: "Spork, OTP-style",
    title: "Supervisors that *really restart*.",
    kicker:
      "GenServers, actors, links and monitors, with supervision trees on top: one-for-one, one-for-all or rest-for-one, with restart limits and backoff. A restart drains the affected children in reverse order before starting them again, and a `GenServer` call's reply is an obligation, so a forgotten reply is caught too.",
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
      note: "A `ManagedSupervisor` from `SupervisorBuilder`, in virtual time. Children here fail by returning `Err`; WebAssembly builds abort on panic, so this page can't show a panicking child, though the native runtime restarts those the same way.",
    }),
  });
}

export const stack = {
  chapter,
  render: (o: StackInput) => [chapterOpen(chapter), inside(), protocols(), coverage(), supervision(o), chapterClose].join("\n"),
};
