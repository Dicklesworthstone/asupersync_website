/**
 * `bun run smoke [origin]`: checks a running copy of the site (default https://asupersync.com) the way a
 * visitor meets it. HTTP first: the pages, the 404, the old site's addresses, the engine's content type, and
 * caching of hashed files (and not of a 404 among them). Then in Chrome: no code box scrolls up and down;
 * the hero replays the build's run to the same trace; every live figure runs the engine when its control is
 * used and shows the result (the budget, the timeline, the race, hedging, the leak, the words, the schedule
 * search, the sweep, the seeds, the GenServer, the supervisor, the breaker and the RaptorQ decode); no figure
 * fails to start, and
 * nothing logs an error.
 */
import { chromium, type Page } from "playwright-core";

const origin = (process.argv[2] ?? "https://asupersync.com").replace(/\/$/, "");
const UA = "asupersync-website-smoke (+https://github.com/Dicklesworthstone/asupersync_website)";
const problems: string[] = [];
const ok: string[] = [];
const expect = (pass: boolean, what: string) => (pass ? ok : problems).push(what);
const get = (path: string, init: RequestInit = {}) => fetch(origin + path, { ...init, headers: { "user-agent": UA } });

/* ---------- HTTP ---------- */
for (const path of ["/", "/start/", "/atp/"]) {
  const res = await get(path);
  expect(res.status === 200 && (res.headers.get("content-type") ?? "").includes("text/html"), `${path} is 200 HTML`);
}
const missing = await get("/no-such-page");
expect(missing.status === 404 && (await missing.text()).includes("No region"), "an unknown path gets the 404 page with status 404");
const home = await (await get("/")).text();
const config = JSON.parse(home.match(/id="as-config">(.*?)<\/script>/)?.[1] ?? "{}") as Record<string, string>;
const wasm = await get(config.wasm ?? "/missing.wasm", { method: "HEAD" });
expect(wasm.ok && wasm.headers.get("content-type") === "application/wasm", `the engine is served as application/wasm (${wasm.headers.get("content-type")})`);
expect(/immutable/.test(wasm.headers.get("cache-control") ?? ""), "the engine is cached as immutable");
const font = home.match(/rel="preload" href="(\/assets\/[^"]+\.woff2)"/)?.[1];
const fontRes = await get(font ?? "/missing.woff2", { method: "HEAD" });
expect(fontRes.ok && /immutable/.test(fontRes.headers.get("cache-control") ?? ""), `the preloaded font has a hashed name and is cached as immutable (${font})`);
const gone = await get("/assets/no-such-file.js", { method: "HEAD" });
expect(gone.status === 404 && !/immutable/.test(gone.headers.get("cache-control") ?? ""), `a missing file under /assets/ is a 404 that browsers won't keep (${gone.headers.get("cache-control")})`);
for (const [from, to] of [
  ["/showcase", "/"],
  ["/architecture", "/"],
  ["/getting-started", "/start/"],
  ["/spec-explorer?doc=integration", "https://github.com/Dicklesworthstone/asupersync/blob/main/docs/integration.md"],
  ["/spec-explorer?doc=formal-semantics", "https://github.com/Dicklesworthstone/asupersync/blob/main/asupersync_v4_formal_semantics.md"],
  ["/images/atp-og.jpg", "/media/share/atp-og.jpg"],
  ["/favicon.ico", "/icon.svg"],
] as const) {
  const res = await get(from, { redirect: "manual" });
  const where = res.headers.get("location") ?? "";
  expect(res.status === 301 && (where === to || where === origin + to), `${from} moves to ${to} (${res.status} → ${where})`);
}
if (origin === "https://asupersync.com") {
  const www = await fetch("https://www.asupersync.com/start/", { redirect: "manual", headers: { "user-agent": UA } });
  expect(www.status === 308 && www.headers.get("location") === "https://asupersync.com/start/", `www redirects to the apex with 308 (${www.status} → ${www.headers.get("location")})`);
}

/* ---------- In the browser ---------- */
const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors: string[] = [];
const open = async (path: string, width = 1440, height = 900) => {
  const p = await browser.newPage({ viewport: { width, height }, userAgent: UA });
  p.on("pageerror", (e) => errors.push(`${path} at ${width}px: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && errors.push(`${path} at ${width}px: ${m.text()}`));
  await p.goto(origin + path, { waitUntil: "networkidle" });
  return p;
};

// A code box that scrolls up and down takes any wheel or trackpad swipe that starts over it.
const tallBoxes = () => {
  const hid = [...document.querySelectorAll<HTMLElement>("[hidden]")].filter((h) => h.querySelector("pre"));
  for (const h of hid) h.hidden = false;
  const found = [...document.querySelectorAll<HTMLElement>("pre")]
    .filter((p) => /auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)
    .map((p) => `${(p.closest("[data-fig]") as HTMLElement | null)?.dataset.fig ?? "page"} +${p.scrollHeight - p.clientHeight}px`);
  for (const h of hid) h.hidden = true;
  return found;
};
const tall: string[] = [];
for (const [path, width, height] of [["/", 1440, 900], ["/", 390, 844], ["/start/", 1440, 900], ["/start/", 390, 844], ["/atp/", 390, 844]] as const) {
  const p = await open(path, width, height);
  for (const t of await p.evaluate(tallBoxes)) tall.push(`${path} at ${width}px: ${t}`);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(wide <= 1, `${path} at ${width}px has no sideways scroll (${wide}px over)`);
  await p.close();
}
expect(tall.length === 0, `no code box scrolls up and down${tall.length ? `: ${tall.join(", ")}` : ""}`);

const page = await open("/");
/** Brings a figure into view, waits for it to mount, and returns a locator scoped to it. */
async function figure(p: Page, name: string) {
  await p.evaluate((n) => document.querySelector(`[data-fig="${n}"]`)?.scrollIntoView({ behavior: "instant", block: "center" }), name);
  await p.waitForSelector(`[data-fig="${name}"][data-ready]`, { timeout: 15000 });
  return p.locator(`[data-fig="${name}"]`);
}
/** Waits for a figure's run to finish: its busy mark comes and goes. */
const settled = (p: Page, name: string) =>
  p.waitForFunction((n) => !document.querySelector(`[data-fig="${n}"]`)?.hasAttribute("data-busy"), name, { timeout: 30000 });
const say = (p: Page, name: string, out = "say") => p.locator(`[data-fig="${name}"] [data-out="${out}"]`).innerText();

// The hero: Run again with the inputs the build used reproduces the recorded trace, bit for bit.
{
  const hero = await figure(page, "hero");
  // The hash the build wrote shows again once the recorded run has played (it reads as dots while it plays).
  await page.waitForFunction(() => document.querySelector('[data-fig="hero"]')?.hasAttribute("data-played"), null, { timeout: 15000 });
  const recorded = await hero.locator('[data-out="fp"]').innerText();
  await hero.locator("[data-again]").click();
  await page.waitForFunction(() => /Run 1 in this tab/.test(document.querySelector('[data-fig="hero"] [data-out="runs"]')?.textContent ?? ""), null, { timeout: 30000 });
  const runs = await hero.locator('[data-out="runs"]').innerText();
  const fp = await hero.locator('[data-out="fp"]').innerText();
  expect(/Same trace as the build/.test(runs) && fp === recorded, `the hero's rerun reproduces the build's trace (${recorded} → ${fp})`);
  await hero.locator('[data-seg="cancel"] button[data-v="none"]').click();
  await page.waitForFunction(() => /Run 2 in this tab/.test(document.querySelector('[data-fig="hero"] [data-out="runs"]')?.textContent ?? ""), null, { timeout: 30000 });
  const none = await hero.locator('[data-out="runs"]').innerText();
  expect(/nothing cancelled/.test(none) && /Run it again/.test(none), `cancelling nothing gives a new trace, every request finishing (${none.slice(0, 80)}…)`);
  const drawn = await page.evaluate(() => document.querySelector(".hero-field")?.hasAttribute("data-drawn"));
  expect(drawn === true, "the hero's canvas takes over from the build's still");
}
// The budget: an outer deadline of 60 ms cancels the task at 60 ms.
{
  const fig = await figure(page, "budget");
  await fig.locator('[data-range="outer"] input').fill("60");
  await page.waitForFunction(() => /60 ms/.test(document.querySelector('[data-fig="budget"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  expect(/Deadline/.test(await say(page, "budget")), `the budget figure cancels at the tighter deadline (${await say(page, "budget")})`);
}
// The timeline: cancelling nothing redraws it with every obligation committed.
{
  const fig = await figure(page, "close");
  await fig.locator('[data-seg="ctarget"] button[data-v="none"]').click();
  await settled(page, "close");
  expect(/nothing cancelled/.test(await say(page, "close")) && (await fig.locator('.g-end[data-st="aborted"]').count()) === 0, "the timeline redraws for no cancel, with nothing aborted");
}
// The race: make replica-c fastest and it wins.
{
  const fig = await figure(page, "race");
  await fig.locator('[data-range="r2"] input').fill("20");
  await page.waitForFunction(() => /replica-c won/.test(document.querySelector('[data-fig="race"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  expect(true, "the race reruns, and the fastest replica wins");
}
// Hedging: with more slow replica calls it reruns, and every losing call is still drained.
{
  const fig = await figure(page, "hedge");
  await fig.locator('[data-seg="slow"] button[data-v="15"]').click();
  await page.waitForFunction(() => /15% of replica calls slow/.test(document.querySelector('[data-fig="hedge"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  const text = await say(page, "hedge");
  expect(/Ran in/.test(text) && /every obligation was resolved/.test(text), `hedging reruns with more slow calls and drains every loser (${text.slice(0, 90)}…)`);
}
// The leak: without the abort, the obligation-leak oracle fails.
{
  const fig = await figure(page, "leak");
  await fig.locator('[data-seg="variant"] button[data-v="leaky"]').click();
  await settled(page, "leak");
  // The list the figure writes, not the hidden copies that keep its room.
  const failed = await fig.locator('[data-out="oracles"] li[data-ok="false"] code').allInnerTexts();
  expect(failed.includes("obligation_leak"), `the lab catches the forgotten abort (${failed.join(", ")})`);
}
// Every word arrives: a longer wait loses fewer words with the dropped send, and reserve-then-send loses none.
{
  const fig = await figure(page, "words");
  await fig.locator('[data-range="tick"] input').fill("12");
  await page.waitForFunction(() => /a 12 ms tick/.test(document.querySelector('[data-fig="words"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  const text = await say(page, "words");
  const lost = await fig.locator('[data-out="text-reserved"] .w.lost').count();
  expect(/Ran in/.test(text) && /delivered all 85, in order/.test(text) && lost === 0, `reserve-then-send delivers every word (${text.slice(0, 120)}…)`);
}
// Every seed, every oracle: planting the bug fails some seeds, each by obligation_leak, and opens the first.
{
  const fig = await figure(page, "sweep");
  await fig.locator('[data-seg="variant"] button[data-v="buggy"]').click();
  await page.waitForFunction(() => /the planted bug fails/.test(document.querySelector('[data-fig="sweep"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 60000 });
  const bad = await fig.locator(".sw-grid i.bad").count();
  await page.waitForFunction(() => /obligation_leak/.test(document.querySelector('[data-fig="sweep"] [data-out="which"]')?.textContent ?? ""), null, { timeout: 30000 });
  expect(bad > 0 && bad < 512, `the sweep finds the planted bug in some seeds, not all (${bad} of 512)`);
}
// The search: the fix passes every schedule, and the search is exhausted.
{
  const fig = await figure(page, "explore");
  await fig.locator('[data-seg="variant"] button[data-v="fixed"]').click();
  await settled(page, "explore");
  const text = await say(page, "explore", "summary");
  expect(/^All \d+/.test(text) && /SearchExhausted/.test(text) && (await fig.locator(".ex-cells i.f").count()) === 0, `the fix passes every schedule (${text})`);
}
// The seeds: running them again gives exactly the same strips.
{
  const fig = await figure(page, "seeds");
  const before = await fig.locator('[data-out="strips"]').innerHTML();
  await fig.locator("[data-again]").click();
  await settled(page, "seeds");
  expect((await fig.locator('[data-out="strips"]').innerHTML()) === before, "the same seeds give the same schedules again");
}
// The GenServer: with no crash, the first generation answers every call; with six clients, there are eight lanes.
{
  const fig = await figure(page, "actors");
  await fig.locator('[data-seg="crash"] button[data-v="0"]').click();
  await page.waitForFunction(() => /No crash/.test(document.querySelector('[data-fig="actors"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  await fig.locator('[data-seg="clients"] button[data-v="6"]').click();
  await settled(page, "actors");
  const lanes = await fig.locator('[data-out="lanes"] li').count();
  expect(lanes === 8 && /Ran in/.test(await say(page, "actors")), `the GenServer reruns with six clients and no crash (${lanes} lanes)`);
}
// The supervisor: one-for-all restarts the sibling too.
{
  const fig = await figure(page, "supervise");
  await fig.locator('[data-seg="policy"] button[data-v="one_for_all"]').click();
  await settled(page, "supervise");
  expect(/Ran in/.test(await say(page, "supervise")) && (await fig.locator(".gen.cxl").count()) > 0, "one-for-all restarts the steady sibling with the flaky one");
}
// The breaker: a shorter outage reruns both, and the breaker still opens and turns calls away.
{
  const fig = await figure(page, "breaker");
  await fig.locator('[data-range="outage"] input').fill("600");
  await page.waitForFunction(() => /a 600 ms outage/.test(document.querySelector('[data-fig="breaker"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  const text = await say(page, "breaker");
  expect(/opened after/.test(text), `the breaker opens in a shorter outage too (${text.slice(0, 90)}…)`);
}
// The home page's RaptorQ figure: the picture is drawn, and a run with less loss rebuilds it.
{
  const fig = await figure(page, "raptorq");
  await fig.locator('[data-range="loss"] input').fill("10");
  await page.waitForFunction(() => /Rebuilt, byte for byte/.test(document.querySelector('[data-fig="raptorq"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  const painted = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-fig="raptorq"] canvas[data-out="out"]')!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 60) lit++;
    return lit / (c.width * c.height);
  });
  expect(painted > 0.5, `the rebuilt picture is drawn (${Math.round(painted * 100)}% of pixels lit)`);
}
const fails = await page.locator(".fig-error").count();
expect(fails === 0, `no figure on / fails to start (${fails})`);
await page.close();

// The ATP page's decoder: losing a fifth of the packets with no repair symbols can't be decoded, and it says so.
{
  const p = await open("/atp/");
  const fig = await figure(p, "raptorq");
  await fig.locator('[data-range="repair"] input').fill("0");
  await p.waitForFunction(() => /Not enough to rebuild/.test(document.querySelector('[data-fig="raptorq"] [data-out="say"]')?.textContent ?? ""), null, { timeout: 30000 });
  expect(true, "the decoder refuses honestly when too many symbols are lost");
  await p.close();
}

expect(errors.length === 0, `nothing logs an error${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
for (const o of ok) console.log(`  ok  ${o}`);
for (const p of problems) console.log(`  FAIL ${p}`);
console.log(problems.length ? `Smoke failed: ${problems.length} of ${ok.length + problems.length} checks.` : `Smoke passed: ${ok.length} checks against ${origin}.`);
process.exit(problems.length ? 1 : 0);
