/**
 * `bun run stills`: draws the share images into media/share/, two per page: 1200 × 630 for Open Graph
 * (LinkedIn, Facebook, Slack, iMessage) and 1200 × 600 for X. The home page's shows the region map at the end
 * of the run the build recorded, the guide's the on-ramp's code, the ATP page's the recorded RaptorQ decode.
 * Every picture is real output. Needs a build first, and Chrome.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { highlight } from "./code";
import * as facts from "./facts";
import { mapMarkup } from "./heromap";
import type { HeroRun } from "./scenes";

const root = resolve(import.meta.dir, "..");
const out = join(root, "out");
const home = readFileSync(join(out, "index.html"), "utf8");
const config = JSON.parse(home.match(/id="as-config">(.*?)<\/script>/)![1]!);
const run = JSON.parse(readFileSync(join(out, config.hero), "utf8")) as HeroRun;
const mark = home.match(/<svg class="mark"[\s\S]*?<\/svg>/)![0];
const atpPage = readFileSync(join(out, "atp/index.html"), "utf8");
const grid = atpPage.match(/<div class="rq-grid"[^>]*>([\s\S]*?)<\/div>/)![1]!;

/** What every card shares: the page's own fonts and styles, a dark field with a lattice, and a glow. */
const frame = (h: number, body: string) => `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/home.css"><style>
html,body{margin:0;width:1200px;height:${h}px;overflow:hidden;background:#03050a}
body::after{content:none}
.card{position:relative;width:1200px;height:${h}px;overflow:hidden;background:radial-gradient(44rem 34rem at 78% 46%,rgb(91 155 255 / .2),transparent 70%),radial-gradient(30rem 24rem at 4% 100%,rgb(169 139 255 / .12),transparent 70%),#03050a}
.card::before{content:"";position:absolute;inset:0;background-image:linear-gradient(rgb(147 188 255 / .06) 1px,transparent 1px),linear-gradient(90deg,rgb(147 188 255 / .06) 1px,transparent 1px);background-size:48px 48px;mask-image:radial-gradient(80% 80% at 30% 30%,#000 20%,transparent 80%);-webkit-mask-image:radial-gradient(80% 80% at 30% 30%,#000 20%,transparent 80%)}
.card::after{content:"";position:absolute;left:0;right:0;bottom:0;height:6px;background:linear-gradient(90deg,#4fd6ff,#5b9bff 35%,#a98bff 65%,#ffb547)}
.left{position:absolute;left:68px;top:0;bottom:0;width:540px;display:flex;flex-direction:column;justify-content:center;z-index:2}
.brand{font-size:28px;gap:13px}.brand .mark{width:32px;height:32px}
.pill2{display:inline-flex;align-items:center;gap:10px;margin-top:30px;padding:8px 15px;border:1px solid rgb(91 155 255 / .35);border-radius:99px;background:rgb(6 12 28 / .65);font:500 14px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--soft);width:max-content}
.dot{width:9px;height:9px;border-radius:50%;background:#4fd6ff;box-shadow:0 0 0 4px rgb(79 214 255 / .18),0 0 14px #4fd6ff}
h1{margin-top:24px;font-size:80px;line-height:.95;letter-spacing:-.055em}
.sub{margin-top:24px;font-size:23px;line-height:1.42;color:var(--soft);max-width:30ch}
.nums{display:flex;gap:34px;margin-top:30px}
.nums div{display:flex;flex-direction:column;gap:6px}
.nums b{font-size:34px;font-weight:800;letter-spacing:-.04em;color:#fff;line-height:1}
.nums span{font-size:15px;color:var(--muted)}
.url{position:absolute;right:56px;bottom:30px;z-index:3;font:500 16px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.short .pill2{margin-top:22px}.short h1{margin-top:18px;font-size:74px}.short .sub{margin-top:18px;font-size:21px}.short .nums{margin-top:22px}.short .nums b{font-size:30px}
</style></head><body><div class="card${h < 630 ? " short" : ""}">${body}</div><script>document.fonts.ready.then(()=>document.body.dataset.ready="")</script></body></html>`;

const nums = `<div class="nums"><div><b>${facts.fmt(facts.tests)}</b><span>test functions</span></div><div><b>${facts.oracles.all.length}</b><span>lab oracles</span></div><div><b>${facts.h2spec.passed}/${facts.h2spec.total}</b><span>h2spec, strict</span></div></div>`;

function homeCard(h: number) {
  return frame(
    h,
    `<style>.mapbox{position:absolute;right:52px;top:50%;transform:translateY(-50%) scale(${h < 630 ? 0.9 : 0.95});transform-origin:right center;width:560px;z-index:2}.mapbox .rmap{font-size:15px}.tag{position:absolute;right:60px;top:34px;z-index:3;display:flex;gap:10px}.tag span{padding:7px 13px;border:1px solid rgb(255 255 255 / .12);border-radius:99px;background:rgb(6 10 20 / .8);font:600 14px/1 var(--mono);color:#fff}.tag em{font-style:normal;color:#ffd38a}</style>
<div class="left"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>Cancel-correct async · Rust</span>
<h1 class="d1">Async Rust that <em class="g">finishes what it starts</em>.</h1>
<p class="sub">Every task has an owner. Cancel drains and finalizes. Same seed, same schedule.</p>
${nums}</div>
<div class="tag"><span>${run.report.oracles.length}/${run.report.oracles.length} oracles</span><span>trace <em>${run.report.event_hash.slice(0, 12)}</em></span></div>
<div class="mapbox"><div class="rmap">${mapMarkup(run)}</div></div><span class="url">asupersync.com</span>`,
  );
}

function startCard(h: number) {
  const level2 = facts.between(facts.atRelease("examples/onramp_level2.rs"), "let scope", "assert_eq!(sum, 6);");
  const toml = `[dependencies]\nasupersync = "${facts.version}"`;
  return frame(
    h,
    `<style>.stack{position:absolute;right:56px;top:50%;transform:translateY(-50%);width:560px;display:flex;flex-direction:column;gap:14px;z-index:2}.box{border:1px solid var(--line-2);border-radius:18px;background:linear-gradient(180deg,rgb(14 22 44 / .92),rgb(5 9 20 / .95));box-shadow:0 30px 70px -30px #000;overflow:hidden}.box header{display:flex;align-items:center;gap:8px;padding:11px 16px;border-bottom:1px solid var(--line);font:500 13px/1 var(--mono);color:var(--muted)}.box header i{width:9px;height:9px;border-radius:50%;background:#5b9bff}.box pre{margin:0;padding:13px 16px 14px;font:500 13px/1.55 var(--mono);color:#d8dfee;white-space:pre;overflow:hidden}.box pre .k{color:#ffad66}.box pre .s{color:#b5e08a}.box pre .c{color:#7a86a3}.box pre .n{color:#ffd166}.box pre .f{color:#7fd8ff}.box pre .t{color:#b0bcff}h1{font-size:74px}</style>
<div class="left" style="width:500px"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>Get started</span>
<h1 class="d1">From <em class="g">cargo add</em> to quiescence.</h1>
<p class="sub">Stable Rust 1.95, one line in Cargo.toml, and a four-step on-ramp from #[main] to the lab.</p></div>
<div class="stack"><div class="box"><header><i></i>Cargo.toml</header><pre>${highlight(toml, "toml")}</pre></div><div class="box"><header><i></i>examples/onramp_level2.rs</header><pre>${highlight(level2, "rust")}</pre></div></div><span class="url">asupersync.com/start</span>`,
  );
}

function atpCard(h: number) {
  return frame(
    h,
    `<style>.rqbox{position:absolute;right:60px;top:50%;transform:translateY(-50%);width:520px;padding:26px;border:1px solid var(--line-2);border-radius:22px;background:linear-gradient(180deg,rgb(14 22 44 / .9),rgb(5 9 20 / .95));z-index:2}.rqbox .rq-grid{grid-template-columns:repeat(8,1fr);gap:8px}.rqbox .verdict{margin-top:20px;font-size:20px;color:var(--soft)}.rqbox .verdict b{color:#4ade80}.rqbox .micro{display:block;margin-bottom:14px;font-size:13px}</style>
<div class="left"><span class="brand">${mark}Asupersync</span>
<span class="pill2"><span class="dot"></span>ATP · RaptorQ</span>
<h1 class="d1">Files that <em class="g">survive</em> the network.</h1>
<p class="sub">Verified, resumable transfers over TCP, QUIC or RaptorQ fountain codes. Measured against rsync, wins and losses.</p></div>
<div class="rqbox"><span class="micro">Source and repair symbols, some lost</span><div class="rq-grid">${grid}</div><p class="verdict"><b>Recovered</b>, byte for byte, from what arrived.</p></div><span class="url">asupersync.com/atp</span>`,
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
