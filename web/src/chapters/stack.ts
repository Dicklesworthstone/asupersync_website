/** Chapter 5: the whole stack, first-party: what's inside, how far each part has come, and supervision. */
import { bondDiagram, fountainFigure } from "../atp";
import { codebox } from "../code";
import { snippet } from "../engine-code";
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, footItem, icon, range, section, sized, type Chapter } from "../parts";
import { BREAKER, type BreakerRun, type RaptorqRun } from "../scenes";
import { BREAKER_SAY, breakerChart, breakerStats } from "../views";

const chapter: Chapter = {
  id: "stack",
  label: "The stack",
  short: "Stack",
  colour: "#4fd6ff",
  title: "A whole runtime, *built in*.",
  thesis: "HTTP/1.1 to HTTP/3, gRPC, WebSockets, TLS, databases, telemetry, fountain codes and a remote runtime, all on the same `Cx`, regions and cancel protocol. No tokio in the default build.",
  sections: [
    ["inside", "What's inside"],
    ["protocols", "Protocols"],
    ["resilience", "Circuit breakers"],
    ["fountain-codes", "Fountain codes"],
    ["distributed", "Across machines"],
    ["coverage", "The whole ecosystem"],
  ],
};

export interface StackInput {
  /** The same outage without a breaker and with one. */
  breaker: { off: BreakerRun; on: BreakerRun };
  /** The RaptorQ figure's recorded run, where its picture is served, and the release the engine runs. */
  raptorq: RaptorqRun;
  payloadUrl: string;
  engineRelease: string;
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
    kicker: `The crate's \`src/\`: ${facts.fmt(total)} lines across ${shown.length} modules, drawn to scale. Every part speaks \`Cx\`, so a cancel reaches the HTTP handler and the database call alike.`,
    body: figure({
      name: "inside",
      kind: "record",
      todo: "Every module of the crate, by lines of code",
      className: "fig-inside",
      body: `<ol class="tmap" aria-label="Modules of the crate by size">${cells}</ol><ul class="tm-key">${legend}</ul>`,
      note: `Counted at ${facts.head} (${facts.headDate}), tests left out. Around it: ${facts.published} crates on crates.io, ${facts.examples} examples, ${facts.features} cargo features and ${facts.errorCodes} documented error codes.`,
    }),
  });
}

/* ---------- Protocols ---------- */
function protocols() {
  const cards: [name: string, what: string, badge: string][] = [
    ["HTTP/1.1 and HTTP/2", "One listener speaks both, chosen by ALPN or preface, with CONNECT tunnels and gzip and Brotli on the client.", `h2spec ${facts.h2spec.passed}/${facts.h2spec.total}`],
    ["QUIC and HTTP/3", "A native QUIC stack, no quinn: every RFC 9000 frame type, key updates and Retry integrity, with HTTP/3 over real UDP.", "RFC 9000 · 9114"],
    ["gRPC", "All four call shapes, health, reflection, gRPC-Web and load balancing. Each unary call runs in its own region and drains before it answers.", "Unary to bidi · gRPC-Web"],
    ["WebSocket", "Over HTTP/1.1 and over HTTP/2, with permessage-deflate. A connection belongs to its handler's region and closes with it.", "RFC 6455 · 8441"],
    ["Databases", "PostgreSQL on its wire protocol with COPY, LISTEN/NOTIFY and logical replication; MySQL and SQLite beside it. Each cancels the backend's own way.", "Postgres · MySQL · SQLite"],
    ["Telemetry", "Native OTLP metrics, traces and logs over gRPC or HTTP, with W3C trace context through middleware and interceptors.", "OTLP"],
    ["TLS", "rustls underneath, with the crypto provider yours to pick: `tls-ring`, or `tls-core` with no ring at all.", "TLS 1.3"],
    ["Messaging", "Redis and NATS with JetStream in pure Rust, and Kafka on rdkafka, each call taking `&Cx` like everything else in the box.", "Redis · NATS · Kafka"],
  ];
  return section({
    id: "protocols",
    eyebrow: "Protocols",
    title: "The wire, *first-party*.",
    kicker: "Written for this runtime, not adapted to it: a handler's body stream, query or outgoing call lives in its region, and is cancelled and drained with it.",
    body: `<ul class="protos">${cards
      .map(([name, what, badge]) => `<li class="reveal"><h4>${escape(name)}</h4><p>${copy(what)}</p><span class="pstat">${escape(badge)}</span></li>`)
      .join("")}</ul>`,
  });
}

/* ---------- Coverage: the tokio ecosystem, in the box ---------- */
function coverage() {
  const crates = new Set(facts.coverage.flatMap((r) => r.tokio));
  const rows = facts.coverage
    .map(
      (r) =>
        `<li><span class="cv-area">${escape(r.area)}${r.gated ? '<i class="cv-gate" title="Behind a cargo feature">feature</i>' : ""}</span><span class="cv-from">${
          r.tokio.map((t) => `<code>${escape(t)}</code>`).join("") || `<em>${escape(r.instead)}</em>`
        }</span><span class="cv-arrow" aria-hidden="true">${icon("right")}</span><code class="cv-to">${escape(r.surface)}</code></li>`,
    )
    .join("");
  return section({
    id: "coverage",
    eyebrow: "Ecosystem map",
    title: "One dependency, *the whole stack*.",
    kicker: `The ${facts.coverage.length} areas of the tokio ecosystem asupersync covers in the box, and the module that does it. Every one of them speaks \`Cx\`, so a cancel reaches all the way down.`,
    body: figure({
      name: "coverage",
      kind: "record",
      todo: `${crates.size} crate families you'd otherwise assemble, and where each lives instead`,
      className: "fig-coverage",
      body: `<div class="cv-head" aria-hidden="true"><span>Area</span><span>On tokio, you add</span><span></span><span>In asupersync</span></div><ul class="cv">${rows}</ul>`,
      note: `From the "Tokio Ecosystem Coverage Map" in the ${facts.release.tag} README. \`asupersync-tokio-compat\` adapts hyper, tower and tokio-io traits for the crates you keep.`,
    }),
  });
}

/* ---------- Resilience: a circuit breaker through an outage ---------- */
function resilience(o: StackInput) {
  const { off, on } = o.breaker;
  const top = Math.max(...off.buckets.in_flight, ...on.buckets.in_flight);
  const run = (which: "off" | "on", r: typeof off, name: string) =>
    `<div class="bk-run ${which}"><p class="bk-name">${name}</p><div class="bk-chart" data-out="${which}-chart">${breakerChart(r, top)}</div><dl class="bk-stats" data-out="${which}-stats">${breakerStats(r)}</dl></div>`;
  return section({
    id: "resilience",
    eyebrow: "Resilience",
    title: "Fail fast, *recover on its own*.",
    kicker: `A downstream service goes dark for a second. ${on.rps} requests a second keep coming. With asupersync's \`CircuitBreaker\` in the path, callers stop waiting on a dead service, and traffic returns by itself when it comes back.`,
    body: figure({
      name: "breaker",
      kind: "live",
      todo: "The same outage, without a breaker and with one. Set how long it lasts",
      className: "fig-breaker",
      body: `<div class="bk-ctl">${range("outage", "Outage", BREAKER.min, BREAKER.max, BREAKER.step, BREAKER.outage_ms, `${(BREAKER.outage_ms / 1000).toFixed(1)} s`)}</div>
<div class="bk-runs">${run("off", off, "Without a breaker")}${run("on", on, "With <code>CircuitBreaker</code>")}</div>
${sized({ className: "bk-say", attrs: 'data-out="say" aria-live="polite"' }, BREAKER_SAY.done(off, on, null), [
  BREAKER_SAY.done({ ...off, totals: { ...off.totals, time_waiting_on_failures_ns: 888.8e9 } }, { ...on, outage_ms: BREAKER.max, threshold: 88, totals: { ...on.totals, rejected: 8888, time_waiting_on_failures_ns: 88.8e9 } }, 88.8),
  BREAKER_SAY.running,
  BREAKER_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}
<details class="fold"><summary>Each request through the breaker, as it ran</summary>${codebox({ label: "each request, as it ran", source: snippet("breaker"), lang: "rust", copy: false })}</details>`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-bok"></i>', "Answered", "The service replied.")}${footItem('<i class="sw sw-bfail"></i>', "Failed after waiting", "The caller waited out the timeout on a dead service.")}${footItem('<i class="sw sw-bfast"></i>', "Turned away at once", "The open breaker failed the call immediately.")}${footItem('<i class="sw sw-bflight"></i>', "In flight", "Calls waiting at that moment.")}${footItem('<i class="sw sw-bopen"></i>', "Breaker open", "Above the second run: closed, open, or half-open while a probe tests the service.")}</ul>`,
    }),
  });
}

/* ---------- Fountain codes: a picture through a lossy link ---------- */
function fountain(o: StackInput) {
  return section({
    id: "fountain-codes",
    eyebrow: "RaptorQ, RFC 6330",
    title: "Lose packets, *keep every byte*.",
    kicker: "asupersync carries its own RaptorQ fountain codec: any K symbols and a couple of spares rebuild the data, so a lost packet needs no resend. Send a picture through it, or one of your own.",
    body: `${fountainFigure(o.raptorq, o.engineRelease, o.payloadUrl)}<a class="atp-card reveal" href="/atp/"><span class="micro">Built on it</span><b>ATP: file transfer over RaptorQ fountain codes</b><span>Verified, resumable transfers over TCP, QUIC or RaptorQ-over-UDP, from many donors at once.</span><i>${icon("right")}</i></a>`,
  });
}

/* ---------- Beyond one machine ---------- */
function distributed() {
  const cards: [name: string, what: string, badge: string][] = [
    ["Remote runtime", "Run a computation on another node over TCP with mutual TLS: certificate-pinned peers, explicit grants, and exposure beyond loopback only by explicit policy. Remote work needs the `REMOTE` capability on `Cx`.", "mTLS"],
    ["Leases, idempotency, sagas", "The remote protocol carries capabilities, leases, idempotency keys and saga contracts, so a retry or a partial failure has a defined meaning.", "protocol"],
    ["Snapshots on RaptorQ", "Region state encoded into fountain-code symbols, spread across replicas by consistent hashing, and recovered from any quorum of them.", "quorum recovery"],
    ["ATP, many donors", "`atp bond-pull` pulls one file from several machines at once. Each sprays its own slice of symbols; when one dies, the survivors take over its share.", "bonded"],
  ];
  return section({
    id: "distributed",
    eyebrow: "Beyond one machine",
    title: "The same rules, *across machines*.",
    kicker: "Explicit ownership, explicit cancellation and deterministic state carry over the network: remote work is owned, cancellable and accounted for like any local task.",
    body: `<ul class="protos dist">${cards
      .map(([name, what, badge]) => `<li class="reveal"><h4>${escape(name)}</h4><p>${copy(what)}</p><span class="pstat">${escape(badge)}</span></li>`)
      .join("")}</ul>${bondDiagram()}`,
  });
}

export const stack = {
  chapter,
  render: (o: StackInput) => [chapterOpen(chapter), inside(), protocols(), resilience(o), fountain(o), distributed(), coverage(), chapterClose].join("\n"),
};
