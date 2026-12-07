/** /atp/: ATP, the file-transfer tool built on asupersync, with a RaptorQ decode running in the page. */
import { codebox } from "./code";
import * as facts from "./facts";
import { escape, repo } from "./layout";
import { copy, figure, footItem, icon, range, section, sized } from "./parts";
import { RAPTORQ, type RaptorqRun } from "./scenes";
import { RAPTORQ_SAY, symbolGrid } from "./views";

/** The most repair symbols, and the most lost, the sliders allow. */
const REPAIR_MAX = 16;
const DROP_MAX = 16;

export interface AtpInput {
  raptorq: RaptorqRun;
  engineBytes: number;
  /** The asupersync release the engine was built from. */
  engineRelease: string;
}

function fountain(o: AtpInput) {
  const run = o.raptorq;
  return section({
    id: "fountain",
    eyebrow: "RaptorQ, RFC 6330",
    title: "Lose packets, *keep the file*.",
    kicker:
      "A fountain code cuts a file into K source symbols and can make as many repair symbols as you like. Any K of them, plus a small overhead, rebuild the file: a lost packet needs no retransmission, only one more symbol from anywhere. Drop some and decode, here, with asupersync's own RaptorQ codec.",
    level: 2,
    body: figure({
      name: "raptorq",
      kind: "live",
      todo: `A ${RAPTORQ.bytes / 1024} KiB file in ${run.k} source symbols, plus repair symbols. Lose some`,
      className: "fig-raptorq",
      body: `<div class="rq-dials">${range("drop", "Symbols lost", 0, DROP_MAX, 1, RAPTORQ.drop, String(RAPTORQ.drop))}${range("repair", "Repair symbols sent", 0, REPAIR_MAX, 1, RAPTORQ.repair, String(RAPTORQ.repair))}</div>
<div class="rq-grid" data-out="grid" data-slots="${run.k + REPAIR_MAX}" role="img" aria-label="${RAPTORQ_SAY.gridLabel(run)}">${symbolGrid(run, run.k + REPAIR_MAX)}</div>
<div class="rq-rank"><span class="micro">Decoder rank</span><span class="rq-meter"><i data-out="meter" style="--w:${(run.rank.rank / run.rank.columns).toFixed(4)}"></i></span><b data-out="rank">${run.rank.rank} / ${run.rank.columns}</b></div>
${sized({ className: "rq-say", attrs: 'data-out="say" aria-live="polite"' }, RAPTORQ_SAY.verdict(run), [
  RAPTORQ_SAY.verdict({ ...run, recovered: false, received: 88, sent: 88, rank: { rank: 88, columns: 88, deficit: 88 }, detail: "InsufficientSymbols { received: 88, required: 88 }" }),
  RAPTORQ_SAY.running,
  RAPTORQ_SAY.failed("The engine's worker stopped: a long reason that wraps."),
])}`,
      foot: `<ul class="fkey">${footItem('<i class="sw sw-src"></i>', "Source", "The file itself, cut into symbols.")}${footItem('<i class="sw sw-rep"></i>', "Repair", "Made from the source; any of them can stand in for any lost one.")}${footItem('<i class="sw sw-lost"></i>', "Lost", "Dropped on the way, chosen by a seeded generator.")}</ul>`,
      note: `\`SystematicEncoder\` and \`InactivationDecoder\` from asupersync ${o.engineRelease}, compiled to WebAssembly. Decoding can fail at exactly K symbols about one time in a hundred; a couple more make it vanishingly rare.`,
    }),
  });
}

function what() {
  const cards: [string, string][] = [
    ["Three transports", "Plain TCP for trusted networks (refused off loopback unless you insist), QUIC with TLS 1.3, or RaptorQ symbols over UDP with every symbol authenticated."],
    ["Verified before it lands", "Data is checked against SHA-256 and a Merkle commitment before anything is published at the destination. Since 0.7, whole object graphs and manifests are committed too."],
    ["Survives a crash", "Since 0.6, the sender and receiver keep journals: a transfer cut off when a process dies resumes from what already arrived."],
    ["Many donors, one file", "`atp bond-pull` pulls one object from several machines at once. Each sprays its own slice of the symbol stream; a donor that dies costs only its remaining share."],
    ["Compression", "An in-house Zstandard codec that forbids `unsafe`, negotiated per transfer. Opt-in and still marked experimental."],
    ["Structured underneath", "Every transfer runs in a region. Cancel it and its streams, timers and partial writes are drained and cleaned up like any other task's."],
  ];
  return section({
    id: "tool",
    eyebrow: "The tool",
    title: "ATP, *Asupersync Transfer Protocol*.",
    kicker:
      "`atp` sends files and directory trees between machines and is built on the runtime's regions, cancel protocol and RaptorQ codec. Its CLI is `send`, `recv`, `sync`, `bond-pull` and friends; the same engine is a library.",
    level: 2,
    body: `<ul class="protos atp-cards">${cards.map(([t, w]) => `<li class="reveal"><h4>${escape(t)}</h4><p>${copy(w)}</p></li>`).join("")}</ul>`,
  });
}

function measured() {
  const rows = facts.releaseTable("### ATP vs rsync, measured");
  if (rows.length < 4 || rows.some((r) => r.length < 5)) throw Error("atp: the README's ATP table changed shape");
  const max = Math.max(...rows.map((r) => Number(r[4])));
  const body = rows
    .map((r) => {
      const ratio = Number(r[4]);
      const win = ratio < 1;
      return `<li data-win="${win}"><span class="am-load">${escape(r[0]!)}</span><span class="am-regime">${escape(r[1]!.replace(/\s*\(.*\)/, ""))}</span><span class="am-bar"><i style="--w:${(ratio / max).toFixed(3)}"></i><b class="am-one" style="--x:${(1 / max).toFixed(3)}"></b></span><span class="am-ratio">${ratio.toFixed(2)}×</span><span class="am-who">${win ? "ATP faster" : "rsync faster"}</span></li>`;
    })
    .join("");
  return section({
    id: "measured",
    eyebrow: "Measured",
    title: "Against rsync, *wins and losses*.",
    kicker:
      "Encrypted ATP over QUIC against optimally tuned rsync over ssh, on an emulated network, SHA-256 verified every repetition. ATP is faster on a single large file and on lossy links, and slower on small trees over clean links, where per-file overhead swamps a sub-second rsync.",
    level: 2,
    body: figure({
      name: "atp-bench",
      kind: "record",
      todo: "ATP's time as a multiple of rsync's: under 1 is faster",
      className: "fig-atpbench",
      body: `<ol class="am">${body}</ol>`,
      note: "From the committed scorecard of 2026-09-02 (release `atp 0.4.10`, median wall seconds), as quoted in the README. ATP also used 1.6–2.1× rsync's sender memory, and on one real WAN path its QUIC sender was window-limited well below its TCP. The project makes no unqualified \"beats rsync\" claim, and neither does this page.",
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
  return `<header class="page-head"><div class="lattice" aria-hidden="true"></div><div class="wrap"><p class="kick"><span class="joint on" aria-hidden="true" style="--chapter:#4fd6ff"></span>ATP</p><h1 class="d2">Files that <em class="g">survive</em> the network.</h1><p class="lede">${copy(
    "ATP moves files and directory trees over TCP, QUIC or RaptorQ over UDP. Every transfer ends in a verified commit, and one cut off by a crash resumes from its journal. It is part of asupersync, built on its regions and its cancel protocol.",
  )}</p></div></header>
<div class="atp-page" data-mb="${mb}">${fountain(o)}${what()}${measured()}${install()}</div>`;
}
