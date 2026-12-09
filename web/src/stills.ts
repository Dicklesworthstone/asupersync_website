/**
 * `bun run stills`: draws the share images into media/share/, two per page: 1200 × 630 for Open Graph
 * (LinkedIn, Facebook, Slack, iMessage) and 1200 × 600 for X. Every picture is real output:
 * - the home page's is the hero's recorded run, a server cancelled mid-flight, at the height of its drain;
 * - the guide's is the release's Cargo.toml and the second step of its on-ramp;
 * - the ATP page's is the RaptorQ figure's recorded run: the picture as it arrived, with the bands its lost
 *   symbols carried missing, and the picture the decoder rebuilt.
 * Needs a build first, and Chrome.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { DOWNLOADS, PROJECTS, atLeast } from "./chapters/adoption";
import { highlight } from "./code";
import * as facts from "./facts";
import { inFlight, posterTime, svg } from "./heromap";
import { FOUNTAIN, shownTime, type StormRun } from "./scenes";

const root = resolve(import.meta.dir, "..");
const out = join(root, "out");
const home = readFileSync(join(out, "index.html"), "utf8");
const config = JSON.parse(home.match(/id="as-config">(.*?)<\/script>/)![1]!);
const storm = JSON.parse(readFileSync(join(out, config.hero), "utf8")) as StormRun;
const mark = home.match(/<svg class="mark"[\s\S]*?<\/svg>/)![0];
const atpPage = readFileSync(join(out, "atp/index.html"), "utf8");
const stage = atpPage.match(/<div class="rq-stage" data-payload="([^"]+)" data-lost="([^"]*)" data-k="(\d+)"/)!;
const [, payloadUrl, lostList, k] = stage;
const lost = lostList!.split(",").filter(Boolean).map(Number);
const lostSource = lost.filter((esi) => esi < Number(k)).length;

/** What every card shares: the page's own fonts and styles, a dark field with a lattice, glows, and an accent line. */
const frame = (h: number, body: string) => `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/home.css"><style>
html,body{margin:0;width:1200px;height:${h}px;overflow:hidden;background:#03050a}
body::after{content:none}
.card{position:relative;width:1200px;height:${h}px;overflow:hidden;background:radial-gradient(40rem 34rem at 80% 50%,rgb(91 155 255 / .22),transparent 70%),radial-gradient(30rem 24rem at 0% 100%,rgb(169 139 255 / .14),transparent 70%),radial-gradient(24rem 18rem at 60% 0%,rgb(79 214 255 / .08),transparent 70%),#03050a}
.card::before{content:"";position:absolute;inset:0;background-image:linear-gradient(rgb(147 188 255 / .06) 1px,transparent 1px),linear-gradient(90deg,rgb(147 188 255 / .06) 1px,transparent 1px);background-size:48px 48px;mask-image:radial-gradient(80% 80% at 28% 30%,#000 20%,transparent 80%);-webkit-mask-image:radial-gradient(80% 80% at 28% 30%,#000 20%,transparent 80%)}
.card::after{content:"";position:absolute;left:0;right:0;bottom:0;height:6px;background:linear-gradient(90deg,#4fd6ff,#5b9bff 30%,#a98bff 60%,#ffb547 85%,#4ade80)}
.left{position:absolute;left:64px;top:0;bottom:0;width:560px;display:flex;flex-direction:column;justify-content:center;z-index:3}
.brand{font-size:28px;gap:13px}.brand .mark{width:34px;height:34px}
.pill2{display:inline-flex;align-items:center;gap:10px;margin-top:28px;padding:8px 15px;border:1px solid rgb(91 155 255 / .35);border-radius:99px;background:rgb(6 12 28 / .7);font:500 14px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--soft);width:max-content}
.dot{width:9px;height:9px;border-radius:50%;background:#4fd6ff;box-shadow:0 0 0 4px rgb(79 214 255 / .18),0 0 14px #4fd6ff}
h1{margin-top:22px;font-size:78px;line-height:.95;letter-spacing:-.055em}
.sub{margin-top:22px;font-size:23px;line-height:1.42;color:var(--soft);max-width:29ch}
.nums{display:flex;gap:30px;margin-top:28px}
.nums div{display:flex;flex-direction:column;gap:6px}
.nums b{font-size:32px;font-weight:800;letter-spacing:-.04em;color:#fff;line-height:1}
.nums span{font-size:15px;color:var(--muted)}
.url{position:absolute;right:56px;bottom:30px;z-index:4;font:500 16px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.chipx{position:absolute;z-index:4;display:flex;align-items:center;gap:10px;padding:9px 15px;border:1px solid rgb(255 255 255 / .12);border-radius:99px;background:rgb(5 9 20 / .86);box-shadow:0 14px 34px -14px #000;font:500 15px/1 var(--sans);color:var(--soft);white-space:nowrap}
.chipx b{font:700 16px/1 var(--mono);color:#fff}.chipx .ok{color:#4ade80}.chipx .am{color:#ffd38a}.chipx .cy{color:#4fd6ff}
.short .pill2{margin-top:20px}.short h1{margin-top:16px;font-size:72px}.short .sub{margin-top:16px;font-size:21px}.short .nums{margin-top:20px}.short .nums b{font-size:29px}
</style></head><body><div class="card${h < 630 ? " short" : ""}">${body}</div><script>(window.draw?window.draw():Promise.resolve()).then(()=>document.fonts.ready).then(()=>document.body.dataset.ready="")</script></body></html>`;

const nums = `<div class="nums"><div><b>${atLeast(DOWNLOADS.total)}</b><span>crates.io downloads</span></div><div><b>${PROJECTS.length}</b><span>projects built on it</span></div><div><b>${facts.fmt(facts.tests)}</b><span>tests</span></div><div><b>${facts.leanTheorems}</b><span>Lean theorems</span></div></div>`;

/**
 * The home page: a server cancelled mid-flight, every region draining, finalizing and closing, nothing leaked.
 * The server's field is drawn larger than the card and runs off its right edge, lit from behind.
 */
function homeCard(h: number) {
  const t = posterTime(storm);
  const size = 760;
  const top = (h - size) / 2;
  const passed = storm.report.oracles.filter((o) => o.passed).length;
  return frame(
    h,
    `<style>.field{position:absolute;right:-96px;top:${top}px;width:${size}px;height:${size}px;z-index:2}.field::before{content:"";position:absolute;inset:4%;border-radius:50%;background:radial-gradient(closest-side,rgb(255 181 71 / .14),rgb(91 155 255 / .10) 55%,rgb(169 139 255 / .05) 75%,transparent)}.field svg{position:absolute;inset:0;width:100%;height:100%;filter:drop-shadow(0 0 22px rgb(255 181 71 / .22)) drop-shadow(0 0 40px rgb(91 155 255 / .2))}.field svg text{display:none}.nums{gap:26px}.nums b{font-size:30px}.left{width:600px}h1{font-size:82px}</style>
<div class="left"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>Cancel-correct async · Rust · v${facts.version}</span>
<h1 class="d1">Async Rust that <em class="g">finishes what it starts</em>.</h1>
<p class="sub">Every task owned. Every cancel drained. Every bug on replay.</p>
${nums}</div>
<div class="field">${svg(storm, t)}</div>
<span class="chipx" style="top:${h < 630 ? 34 : 40}px;right:52px">Requests in flight <b class="cy">${inFlight(storm)}</b></span>
<span class="chipx" style="top:${h < 630 ? 34 : 40}px;left:640px">Cancelled at <b class="am">${shownTime(storm.server.cancel_requested ?? 0)}</b></span>
<span class="chipx" style="bottom:${h < 630 ? 74 : 80}px;left:672px">Obligations leaked <b class="ok">${storm.totals.leaked}</b></span>
<span class="chipx" style="bottom:${h < 630 ? 74 : 80}px;right:52px">Oracles <b class="ok">${passed}/${storm.report.oracles.length}</b></span>
<span class="url">asupersync.com</span>`,
  );
}

function startCard(h: number) {
  const level2 = facts.between(facts.atRelease("examples/onramp_level2.rs"), "let scope", "assert_eq!(sum, 6);");
  const toml = `[dependencies]\nasupersync = "${facts.version}"`;
  const steps = ["#[main]", "budgets", "fan-out", "the lab"].map((s, i) => `<span><i>${i}</i>${s}</span>`).join("");
  return frame(
    h,
    `<style>.stack{position:absolute;right:56px;top:50%;transform:translateY(-50%);width:560px;display:flex;flex-direction:column;gap:14px;z-index:2}.box{border:1px solid var(--line-2);border-radius:18px;background:linear-gradient(180deg,rgb(14 22 44 / .92),rgb(5 9 20 / .95));box-shadow:0 30px 70px -30px #000,0 0 60px -20px rgb(91 155 255 / .35);overflow:hidden}.box header{display:flex;align-items:center;gap:8px;padding:11px 16px;border-bottom:1px solid var(--line);font:500 13px/1 var(--mono);color:var(--muted)}.box header i{width:9px;height:9px;border-radius:50%;background:#5b9bff}.box pre{margin:0;padding:13px 16px 14px;font:500 13px/1.55 var(--mono);color:#d8dfee;white-space:pre;overflow:hidden}.box pre .k{color:#ffad66}.box pre .s{color:#b5e08a}.box pre .c{color:#7a86a3}.box pre .n{color:#ffd166}.box pre .f{color:#7fd8ff}.box pre .t{color:#b0bcff}h1{font-size:74px}.steps{display:flex;gap:8px;margin-top:26px}.steps span{display:flex;align-items:center;gap:8px;white-space:nowrap;padding:8px 12px;border:1px solid var(--line-2);border-radius:12px;background:rgb(6 12 28 / .7);font:500 14px/1 var(--mono);color:var(--soft)}.steps i{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:rgb(108 200 247 / .2);font-style:normal;font-size:12px;color:#6cc8f7}</style>
<div class="left" style="width:520px"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>Get started</span>
<h1 class="d1">From <em class="g">cargo add</em> to quiescence.</h1>
<p class="sub">Stable Rust, one line in Cargo.toml, and a four-step on-ramp to a lab test that replays.</p>
<div class="steps">${steps}</div></div>
<div class="stack"><div class="box"><header><i></i>Cargo.toml</header><pre>${highlight(toml, "toml")}</pre></div><div class="box"><header><i></i>examples/onramp_level2.rs</header><pre>${highlight(level2, "rust")}</pre></div></div><span class="url">asupersync.com/start</span>`,
  );
}

/** ATP: the RaptorQ figure's recorded run, the picture as it arrived and as the decoder rebuilt it. */
function atpCard(h: number) {
  const W = FOUNTAIN.width;
  const H = FOUNTAIN.height;
  const rows = FOUNTAIN.symbol / (W * 3);
  // Every packet sent, source then repair, the lost ones struck out: the figure's own strip.
  const sent = Number(k) + FOUNTAIN.repair;
  const gone = new Set(lost);
  const strip = Array.from({ length: sent }, (_, esi) => `<i class="${gone.has(esi) ? "x" : esi < Number(k) ? "s" : "r"}"></i>`).join("");
  return frame(
    h,
    `<style>.strip{position:absolute;right:52px;width:536px;bottom:${h < 630 ? 84 : 96}px;display:grid;grid-template-columns:repeat(20,1fr);gap:5px;z-index:2}.strip i{aspect-ratio:1.6;border-radius:3px;background:#5b9bff}.strip i.r{background:#a98bff}.strip i.x{background:rgb(251 113 133 / .2);outline:1.5px solid #fb7185;outline-offset:-1.5px}.legend{position:absolute;right:52px;width:536px;bottom:${h < 630 ? 56 : 66}px;display:flex;gap:18px;font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);z-index:2}.legend span{display:flex;align-items:center;gap:7px}.legend i{width:12px;height:8px;border-radius:2px;background:#5b9bff}.legend .r{background:#a98bff}.legend .x{background:rgb(251 113 133 / .2);outline:1.5px solid #fb7185}.pics{top:${h < 630 ? 42 : 48}% !important}
.pics{position:absolute;right:52px;top:50%;transform:translateY(-50%);display:flex;align-items:center;gap:18px;z-index:2}.pic{display:flex;flex-direction:column;gap:10px}.pic canvas{width:240px;height:180px;border-radius:16px;border:1px solid var(--line-2);image-rendering:pixelated;box-shadow:0 24px 60px -24px #000}.pic.out canvas{border-color:rgb(74 222 128 / .6);box-shadow:0 0 0 5px rgb(74 222 128 / .1),0 24px 60px -20px rgb(74 222 128 / .55)}.pic span{font:600 13px/1.3 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}.pic.out span{color:#4ade80}.via{display:flex;flex-direction:column;align-items:center;gap:6px;font:600 12px/1.2 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:#4fd6ff;text-align:center}.via svg{width:30px;height:30px}.card h1{font-size:64px}</style>
<div class="left" style="width:500px"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>ATP · RaptorQ, in your browser</span>
<h1 class="d1">Lose packets. <em class="g">Keep every byte.</em></h1>
<p class="sub">${lostSource} of ${k} source symbols lost on the way; asupersync's fountain decoder rebuilt the picture, byte for byte.</p></div>
<div class="pics"><div class="pic"><canvas width="${W}" height="${H}" id="in"></canvas><span>What arrived</span></div><div class="via"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>decode</div><div class="pic out"><canvas width="${W}" height="${H}" id="out"></canvas><span>✓ Rebuilt</span></div></div>
<div class="strip">${strip}</div>
<div class="legend"><span><i></i>source</span><span><i class="r"></i>repair</span><span><i class="x"></i>lost: ${lost.length} of ${sent} packets</span></div>
<span class="url">asupersync.com/atp</span>
<script>window.draw=async()=>{const rgb=new Uint8Array(await (await fetch(${JSON.stringify(payloadUrl)})).arrayBuffer());const lost=new Set(${JSON.stringify(lost.filter((esi) => esi < Number(k)))});for(const id of ["in","out"]){const ctx=document.getElementById(id).getContext("2d");const img=ctx.createImageData(${W},${H});for(let p=0;p<${W * H};p++){const gone=id==="in"&&lost.has(Math.floor(Math.floor(p/${W})/${rows}));const n=((p*2654435761)>>>24)&63;img.data.set(gone?[40+n,10+(n>>2),18+(n>>1),255]:[rgb[p*3],rgb[p*3+1],rgb[p*3+2],255],p*4)}ctx.putImageData(img,0,0)}}</script>`,
  );
}

const cards: Record<string, [number, string]> = {
  "home-og": [630, homeCard(630)],
  "home-x": [600, homeCard(600)],
  "start-og": [630, startCard(630)],
  "start-x": [600, startCard(600)],
  "atp-og": [630, atpCard(630)],
  "atp-x": [600, atpCard(600)],
};

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const card = cards[path.slice(1)];
    if (card) return new Response(card[1], { headers: { "content-type": "text/html" } });
    const file = Bun.file(join(out, path));
    return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
  },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
mkdirSync(join(root, "media/share"), { recursive: true });
for (const [name, [h]] of Object.entries(cards)) {
  const page = await browser.newPage({ viewport: { width: 1200, height: h }, deviceScaleFactor: 1 });
  await page.goto(`http://localhost:${server.port}/${name}`);
  await page.waitForSelector("body[data-ready]");
  await page.screenshot({ path: join(root, `media/share/${name}.jpg`), type: "jpeg", quality: 90 });
  await page.close();
  console.log(`Drew media/share/${name}.jpg (1200 × ${h})`);
}
await browser.close();
server.stop();
