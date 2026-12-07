/**
 * Lose packets, keep every byte: a picture encoded with RaptorQ, a seeded share of its symbols lost, and the
 * decode, in the engine. The picture is the payload: each source symbol is two rows of it, so a lost one is a
 * missing band in what arrived, and the decoder's bytes are drawn as they came back. A visitor can send a
 * picture of their own; it is scaled to the same size in this tab and never sent anywhere.
 */
import { latest } from "../client/engine";
import { FOUNTAIN, raptorqRequest, type RaptorqRun } from "../scenes";
import { RAPTORQ_SAY, symbolGrid } from "../views";
import { $, problem, setHTML, setText, slider } from "./lib";

const W = FOUNTAIN.width;
const H = FOUNTAIN.height;
const ROWS = FOUNTAIN.symbol / (W * 3);

/** Bytes as base64, in slices: one call with every byte as an argument would overflow the stack. */
function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Draws RGB bytes on a canvas, with the rows of each source symbol in `missing` as dark static. */
function paint(canvas: HTMLCanvasElement, rgb: Uint8Array, missing: Set<number>) {
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  for (let p = 0; p < W * H; p++) {
    const row = Math.floor(p / W);
    const gone = missing.has(Math.floor(row / ROWS));
    if (gone) {
      // Static in the colour of loss, so a missing band reads at a glance.
      const n = ((p * 2654435761) >>> 24) & 63;
      img.data.set([40 + n, 10 + (n >> 2), 18 + (n >> 1), 255], p * 4);
    } else img.data.set([rgb[p * 3] ?? 0, rgb[p * 3 + 1] ?? 0, rgb[p * 3 + 2] ?? 0, 255], p * 4);
  }
  ctx.putImageData(img, 0, 0);
}

/** A picture file, scaled to cover W × H and cropped to it, as RGB bytes. */
async function pictureBytes(file: File) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const scale = Math.max(W / bitmap.width, H / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, (W - w) / 2, (H - h) / 2, w, h);
  bitmap.close();
  const rgba = ctx.getImageData(0, 0, W, H).data;
  const rgb = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p++) rgb.set(rgba.subarray(p * 4, p * 4 + 3), p * 3);
  return rgb;
}

export default function raptorq(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const stage = $(root, ".rq-stage");
  const canvasIn = $<HTMLCanvasElement>(root, 'canvas[data-out="in"]');
  const canvasOut = $<HTMLCanvasElement>(root, 'canvas[data-out="out"]');
  const own = $<HTMLInputElement>(root, "[data-own]");
  const robot = $<HTMLButtonElement>(root, "[data-robot]");
  // As many cells as the build kept room for (source plus the most repair the slider allows).
  const slots = Number(out("grid").dataset.slots ?? 0);
  let loss: number = FOUNTAIN.loss;
  let repair: number = FOUNTAIN.repair;
  let original: Uint8Array | null = null;
  let payload: Uint8Array | null = null;

  const lostSource = (lost: number[], k: number) => new Set(lost.filter((esi) => esi < k));
  function draw(rgb: Uint8Array, run: { dropped: number[]; k: number; recovered: boolean }, decoded: Uint8Array | null) {
    const missing = lostSource(run.dropped, run.k);
    paint(canvasIn, rgb, missing);
    // The rebuilt picture is the decoder's own bytes; a failed decode shows what it had.
    paint(canvasOut, decoded ?? rgb, decoded ? new Set() : missing);
    stage.toggleAttribute("data-recovered", run.recovered);
  }

  // The build's run, drawn from the picture's bytes and the symbols it lost. The build checked that the
  // decode returned exactly these bytes, so the rebuilt side is the picture itself.
  fetch(stage.dataset.payload!)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(Error(`HTTP ${r.status}`))))
    .then((buf) => {
      const bytes = new Uint8Array(buf);
      if (bytes.length !== W * H * 3) throw Error("The picture is the wrong size.");
      original = payload = bytes;
      const lost = (stage.dataset.lost ?? "").split(",").filter(Boolean).map(Number);
      const recovered = stage.hasAttribute("data-recovered");
      draw(payload, { dropped: lost, k: Number(stage.dataset.k), recovered }, recovered ? payload : null);
    })
    .catch((error) => (out("say").innerHTML = RAPTORQ_SAY.failed(problem(error))));

  const run = latest<RaptorqRun>();
  async function go() {
    if (!payload) return;
    const sending = payload;
    root.setAttribute("data-busy", "");
    out("say").innerHTML = RAPTORQ_SAY.running;
    const k = sending.length / FOUNTAIN.symbol;
    const drop = Math.round(((k + repair) * loss) / 100);
    let res;
    try {
      res = await run(raptorqRequest(drop, repair, FOUNTAIN.seed, toBase64(sending), FOUNTAIN.symbol));
    } catch (error) {
      out("say").innerHTML = RAPTORQ_SAY.failed(problem(error));
      root.removeAttribute("data-busy");
      return;
    }
    // Null: a newer run is out. It draws, and it clears the busy mark.
    if (!res) return;
    const r = res.result;
    draw(sending, r, r.recovered && r.decoded ? fromBase64(r.decoded) : null);
    setText(out("in-cap"), RAPTORQ_SAY.inCap(r));
    setText(out("out-cap"), RAPTORQ_SAY.outCap(r));
    setHTML(out("grid"), symbolGrid(r, slots));
    out("grid").setAttribute("aria-label", RAPTORQ_SAY.gridLabel(r));
    out("meter").style.setProperty("--w", (r.rank.rank / r.rank.columns).toFixed(4));
    setText(out("rank"), `${r.rank.rank} / ${r.rank.columns}`);
    out("say").innerHTML = RAPTORQ_SAY.verdict(r);
    root.toggleAttribute("data-failed", !r.recovered);
    root.removeAttribute("data-busy");
  }
  slider(root, "loss", (v) => `${v}%`, (v) => ((loss = v), void go()));
  slider(root, "repair", String, (v) => ((repair = v), void go()));

  own.addEventListener("change", async () => {
    const file = own.files?.[0];
    if (!file) return;
    try {
      payload = await pictureBytes(file);
    } catch {
      // Not the runtime's doing: the browser couldn't decode the file.
      out("say").textContent = "That file isn't a picture this browser can read. Try a PNG, JPEG or WebP.";
      return;
    } finally {
      own.value = "";
    }
    robot.hidden = false;
    void go();
  });
  robot.addEventListener("click", () => {
    payload = original;
    robot.hidden = true;
    void go();
  });
}
