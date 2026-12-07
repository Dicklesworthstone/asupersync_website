/** /atp/: ATP, the file-transfer tool built on asupersync, with a RaptorQ decode running in the page. */
import { codebox } from "./code";
import * as facts from "./facts";
import { escape, repo } from "./layout";
import { copy, figure, footItem, icon, range, section, sized } from "./parts";
import { FOUNTAIN, type RaptorqRun } from "./scenes";
import { RAPTORQ_SAY, symbolGrid } from "./views";

export interface AtpInput {
  /** The recorded run: the picture sent at the figure's defaults. */
  raptorq: RaptorqRun;
  /** Where the picture's bytes are served. */
  payloadUrl: string;
  engineBytes: number;
  /** The asupersync release the engine was built from. */
  engineRelease: string;
}

/**
 * The RaptorQ figure, on this page and in the home page's stack chapter: a picture sent as RaptorQ symbols
 * over a link that loses some, and what the decoder rebuilt. The picture's bytes are the payload: a source
 * symbol is two rows of it, so a lost source symbol is a missing band in what arrived. The page draws both
 * pictures on canvases from the payload and the run (`data-lost`, the lost symbols the build's run chose).
 */
export function fountainFigure(run: RaptorqRun, engineRelease: string, payloadUrl: string) {
  const slots = run.k + FOUNTAIN.repairMax;
  const pane = (which: "in" | "out", label: string, cap: string) =>
    `<div class="rq-pane ${which}"><p class="micro">${label}</p><div class="rq-frame"><canvas width="${FOUNTAIN.width}" height="${FOUNTAIN.height}" data-out="${which}"></canvas><span class="rq-badge" aria-hidden="true"></span></div><p class="rq-cap" data-out="${which}-cap">${cap}</p></div>`;
  return figure({
    name: "raptorq",
    kind: "live",
    todo: "Send a picture over a link that loses packets",
    className: "fig-raptorq",
    body: `<div class="rq-dials">${range("loss", "Packets lost", 0, FOUNTAIN.lossMax, 5, FOUNTAIN.loss, `${FOUNTAIN.loss}%`)}${range("repair", "Repair symbols sent", 0, FOUNTAIN.repairMax, 2, FOUNTAIN.repair, String(FOUNTAIN.repair))}</div>
<div class="rq-stage" data-payload="${payloadUrl}" data-lost="${run.dropped.join(",")}" data-k="${run.k}"${run.recovered ? " data-recovered" : ""}>
${pane("in", "What arrived", RAPTORQ_SAY.inCap(run))}
<div class="rq-arrow" aria-hidden="true"><span>RaptorQ decode</span>${icon("right")}</div>
${pane("out", "Decoded", RAPTORQ_SAY.outCap(run))}
</div>
<div class="rq-grid" data-out="grid" data-slots="${slots}" role="img" aria-label="${RAPTORQ_SAY.gridLabel(run)}">${symbolGrid(run, slots)}</div>
<div class="rq-rank"><span class="micro">Decoder rank</span><span class="rq-meter"><i data-out="meter" style="--w:${(run.rank.rank / run.rank.columns).toFixed(4)}"></i></span><b data-out="rank">${run.rank.rank} / ${run.rank.columns}</b></div>
${sized({ className: "rq-say", attrs: 'data-out="say" aria-live="polite"' }, RAPTORQ_SAY.verdict(run), [
  RAPTORQ_SAY.verdict({ ...run, recovered: false, received: 88, sent: 88, rank: { rank: 88, columns: 88, deficit: 88 }, detail: "InsufficientSymbols { received: 88, required: 88 }" }),
  RAPTORQ_SAY.verdict({ ...run, received: 88, sent: 100, decode_ms: 888.8 }),
  RAPTORQ_SAY.running,
  RAPTORQ_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}
<div class="rq-own"><label class="btn sm">${icon("redo")}Send your own picture<input type="file" accept="image/*" data-own></label><button type="button" class="btn sm" data-robot hidden>Back to the robot</button><span class="rq-private">It never leaves this tab.</span></div>`,
    foot: `<ul class="fkey">${footItem('<i class="sw sw-src"></i>', "Source", "The picture itself, two rows to a symbol.")}${footItem('<i class="sw sw-rep"></i>', "Repair", "Made from the source; any one can stand in for any lost one.")}${footItem('<i class="sw sw-lost"></i>', "Lost", "Dropped on the way, chosen by a seeded generator.")}</ul>`,
    note: `\`SystematicEncoder\` and \`InactivationDecoder\` from asupersync ${engineRelease}, compiled to WebAssembly. Any K symbols and a couple of spares rebuild every byte.`,
  });
}

/**
 * `atp bond-pull`, drawn: three donors each spray their own slice of the symbol stream at one receiver; one
 * dies partway, and its share moves to the two that remain. The receiver decodes from the union and verifies.
 */
export function bondDiagram() {
  const donors: [name: string, y: number, colour: string][] = [
    ["donor A", 52, "#4fd6ff"],
    ["donor B", 150, "#a98bff"],
    ["donor C", 248, "#ffb547"],
  ];
  const rx = 690;
  const ry = 150;
  const stream = ([, y, col]: (typeof donors)[number], dies: boolean) => {
    const sq: string[] = [];
    for (let i = 0; i < 9; i++) {
      const f = (i + 0.6) / 9.6;
      const x = 210 + (rx - 210) * f;
      const yy = y + (ry - y) * f;
      if (dies && f > 0.48) continue;
      sq.push(`<rect x="${(x - 6).toFixed(1)}" y="${(yy - 6).toFixed(1)}" width="12" height="12" rx="2.5" fill="${col}"/>`);
    }
    return `<path d="M210 ${y} L${rx} ${ry}" class="bd-line${dies ? " dead" : ""}" stroke="${col}"/>${sq.join("")}`;
  };
  // The dead donor's share, taken up by the survivors: repair symbols outlined in its colour.
  const extra = donors.slice(0, 2).map(([, y], k) => {
    const f = 0.82 - k * 0.07;
    const x = 210 + (rx - 210) * f;
    const yy = y + (ry - y) * f;
    return `<rect x="${(x - 6).toFixed(1)}" y="${(yy - 20).toFixed(1)}" width="12" height="12" rx="2.5" fill="none" stroke="#ffb547" stroke-width="2"/>`;
  });
  const deadAt = 210 + (rx - 210) * 0.5;
  const deadY = 248 + (ry - 248) * 0.5;
  return `<figure class="bond reveal"><svg viewBox="0 0 900 300" role="img" aria-label="Three donors send slices of one file's symbols to a receiver; donor C fails partway, and donors A and B send its share as extra repair symbols; the receiver decodes from what arrived and verifies it.">
${donors.map((d) => stream(d, d[0] === "donor C")).join("")}${extra.join("")}
<g class="bd-x"><circle cx="${deadAt}" cy="${deadY}" r="13"/><path d="M${deadAt - 5} ${deadY - 5}l10 10M${deadAt + 5} ${deadY - 5}l-10 10"/></g>
${donors.map(([name, y, col]) => `<rect x="40" y="${y - 24}" width="170" height="48" rx="12" class="bd-node" stroke="${col}"/><text x="125" y="${y + 6}" text-anchor="middle" class="bd-t">${name}</text>`).join("")}
<rect x="${rx}" y="${ry - 44}" width="180" height="88" rx="16" class="bd-node rx"/><text x="${rx + 90}" y="${ry - 6}" text-anchor="middle" class="bd-t">receiver</text><text x="${rx + 90}" y="${ry + 20}" text-anchor="middle" class="bd-s">decode · verify</text>
</svg><ol class="bond-steps"><li><b>Slices.</b> Each donor sprays its own range of source and repair symbols over UDP.</li><li><b>A donor drops.</b> Symbols are order-free, so its remaining share simply moves to the survivors.</li><li><b>Verified.</b> The receiver decodes from the union and checks SHA-256 and the Merkle root before anything lands.</li></ol></figure>`;
}

function fountain(o: AtpInput) {
  return section({
    id: "fountain",
    eyebrow: "RaptorQ, RFC 6330",
    title: "Lose packets, *keep every byte*.",
    kicker:
      "A fountain code cuts data into K source symbols and makes as many repair symbols as you like. Any K of them, plus a couple of spares, rebuild the whole thing: a lost packet needs no resend, just one more symbol from anywhere.",
    level: 2,
    body: fountainFigure(o.raptorq, o.engineRelease, o.payloadUrl),
  });
}

function what() {
  const cards: [string, string][] = [
    ["Three transports", "Plain TCP for trusted networks (refused off loopback unless you insist), QUIC with TLS 1.3, or RaptorQ symbols over UDP with every symbol authenticated."],
    ["Verified before it lands", "Data is checked against SHA-256 and a Merkle commitment before anything is published at the destination. Since 0.7, whole object graphs and manifests are committed too."],
    ["Survives a crash", "Since 0.6, the sender and receiver keep journals: a transfer cut off when a process dies resumes from what already arrived."],
    ["Many donors, one file", "`atp bond-pull` pulls one object from several machines at once. Each sprays its own slice of the symbol stream; a donor that dies costs only its remaining share."],
    ["Compression", "An in-house Zstandard codec that forbids `unsafe`, negotiated per transfer."],
    ["Structured underneath", "Every transfer runs in a region. Cancel it and its streams, timers and partial writes are drained and cleaned up like any other task's."],
  ];
  return section({
    id: "tool",
    eyebrow: "The tool",
    title: "ATP, *Asupersync Transfer Protocol*.",
    kicker:
      "`atp` sends files and directory trees between machines and is built on the runtime's regions, cancel protocol and RaptorQ codec. Its CLI is `send`, `recv`, `sync`, `bond-pull` and friends; the same engine is a library.",
    level: 2,
    body: `<ul class="protos atp-cards">${cards.map(([t, w]) => `<li class="reveal"><h4>${escape(t)}</h4><p>${copy(w)}</p></li>`).join("")}</ul>${bondDiagram()}`,
  });
}

/** A regime cell without its parenthesis: "bad (80 ms, 2 % loss, 50 Mbit)" is "bad". */
const regime = (s: string) => s.replace(/\s*\(.*\)/, "");
/** A wall time cell, "0.837 s (noisy)", as seconds. */
const seconds = (s: string) => Number(s.match(/^([\d.]+) s/)?.[1] ?? NaN);

function measured() {
  const rows = facts.releaseTable("### ATP vs rsync, measured");
  if (rows.length < 4 || rows.some((r) => r.length < 5 || !Number.isFinite(seconds(r[2]!)) || !Number.isFinite(seconds(r[3]!))))
    throw Error("atp: the README's ATP table changed shape");
  // The regimes ATP was built for: a single large file, and anything over a lossy link.
  const wins = rows.filter((r) => Number(r[4]) < 1);
  if (wins.length < 3) throw Error("atp: the README's ATP table has fewer than three wins to show");
  // The kicker below says which these are: the large file on every network, and anything else over the lossy link.
  const large = rows[0]![0]!;
  if (!rows.filter((r) => r[0] === large).every((r) => wins.includes(r)) || !wins.every((r) => r[0] === large || regime(r[1]!) === "bad"))
    throw Error("atp: the README's ATP wins are no longer the large file and the lossy link; rewrite the kicker of `measured`");
  const loss = rows.find((r) => regime(r[1]!) === "bad")?.[1]?.match(/\((.*)\)/)?.[1] ?? "";
  const body = wins
    .map((r) => {
      const ours = seconds(r[2]!);
      const theirs = seconds(r[3]!);
      const faster = Math.round((1 - ours / theirs) * 100);
      return `<li><span class="am-load">${escape(r[0]!)}<small>${escape(regime(r[1]!))} network</small></span><span class="am-bars"><span class="am-bar atp"><i style="--w:${(ours / theirs).toFixed(3)}"></i><em>ATP ${ours.toFixed(2)} s</em></span><span class="am-bar rsync"><i style="--w:1"></i><em>rsync ${theirs.toFixed(2)} s</em></span></span><b class="am-gain">${faster}%<small>faster</small></b></li>`;
    })
    .join("");
  return section({
    id: "measured",
    eyebrow: "Measured",
    title: "Faster than rsync, *where it counts*.",
    kicker: `Encrypted ATP over QUIC against tuned rsync over ssh, SHA-256 verified on every repetition: a large file on every network, and a tree of small files over a lossy link${loss ? ` (${loss})` : ""}.`,
    level: 2,
    body: figure({
      name: "atp-bench",
      kind: "record",
      todo: "Median wall time, ATP against rsync on the same emulated network",
      className: "fig-atpbench",
      body: `<ol class="am">${body}</ol>`,
      note: "From the committed scorecard of 2026-09-02 (`atp 0.4.10`), as quoted in the README.",
    }),
  });
}

function install() {
  return section({
    id: "install",
    eyebrow: "Install",
    title: "Build it from the *crate*.",
    kicker: `The \`atp\` binary is behind the \`atp-cli\` feature of asupersync ${facts.version}.`,
    level: 2,
    body: `${codebox({ label: "shell", source: `cargo install asupersync --version ${facts.version} --bin atp --features atp-cli\natp --help`, lang: "toml" })}<div class="btnrow guide-end"><a class="btn go" href="${repo}#raptorq-fountain-coding">The RaptorQ and ATP docs${icon("out")}</a><a class="btn" href="/">${icon("left")}The overview</a></div>`,
  });
}

export function atp(o: AtpInput) {
  const mb = (o.engineBytes / 1e6).toFixed(1);
  const fact = (big: string, small: string) => `<li><b>${escape(big)}</b><span>${escape(small)}</span></li>`;
  return `<header class="page-head"><div class="lattice" aria-hidden="true"></div><div class="wrap"><p class="kick"><span class="joint on" aria-hidden="true" style="--chapter:#4fd6ff"></span>ATP</p><h1 class="d2">Files that <em class="g">survive</em> the network.</h1><p class="lede">${copy(
    "ATP moves files and directory trees over TCP, QUIC or RaptorQ over UDP. Every transfer ends in a verified commit, and one cut off by a crash resumes from its journal. It is part of asupersync, built on its regions and its cancel protocol.",
  )}</p><ul class="atp-facts">${fact("3 transports", "TCP, QUIC, RaptorQ over UDP")}${fact("Verified", "SHA-256 and a Merkle commitment")}${fact("Resumable", "a crash picks up from its journal")}${fact("Many donors", "one file pulled from several machines")}</ul></div></header>
<div class="atp-page" data-mb="${mb}">${fountain(o)}${what()}${measured()}${install()}</div>`;
}
