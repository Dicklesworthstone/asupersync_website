/**
 * Every seed, every oracle: a small server under chaos, swept seed after seed in the engine, a chunk at a
 * time so the grid fills as the runs come back. Any cell can be opened: the engine runs that seed again,
 * with each failing oracle's words, and the trace comes back the same.
 */
import { call } from "../client/engine";
import { SWEEP, sweepRequest, type SweepRun, type SweepSeed, type SweepVariant } from "../scenes";
import { SWEEP_SAY, sweepStats, sweepTally } from "../views";
import { $, $$, blocked, hold, problem, segmented, setHTML } from "./lib";

export default function sweep(root: HTMLElement) {
  const out = (name: string) => $(root, `[data-out="${name}"]`);
  const grid = out("grid");
  const cells = $$<HTMLElement>(grid, "i");
  const replay = $<HTMLButtonElement>(root, "[data-replay]");
  const next = $<HTMLButtonElement>(root, "[data-next]");
  let variant: SweepVariant = "correct";
  /** The runs of the sweep on show, by cell; empty until the page sweeps for itself. */
  let runs: (SweepSeed | undefined)[] = [];
  let picked: number | null = null;
  /** Bumped by each sweep: an older sweep still bringing chunks back stops drawing. */
  let sweepId = 0;
  /** Bumped by each look at a seed: only the newest answer is shown. */
  let lookId = 0;

  function pick(i: number | null) {
    if (picked !== null) cells[picked]?.classList.remove("pick");
    picked = i;
    if (i !== null) cells[i]?.classList.add("pick");
  }

  /** Runs one seed again, with the oracles' words: what a developer does with a seed from a failing sweep. */
  async function look(i: number, replaying: boolean) {
    pick(i);
    const id = ++lookId;
    const seed = SWEEP.from + i;
    const known = runs[i];
    out("which").innerHTML = known ? SWEEP_SAY.seed(known, variant) : `<b>Seed ${seed}</b> · running it again…`;
    out("why").textContent = "";
    hold(replay, true);
    let res;
    try {
      res = await call<SweepRun>(sweepRequest(variant, seed, 1, true));
    } catch (error) {
      if (id === lookId) out("why").innerHTML = SWEEP_SAY.failed(problem(error));
      hold(replay, false);
      return;
    }
    if (id !== lookId) return;
    hold(replay, false);
    const r = res.result.runs[0]!;
    out("which").innerHTML = SWEEP_SAY.seed(r, variant);
    const why = (r.violations ?? []).find((v) => v.name === "obligation_leak") ?? r.violations?.[0];
    if (replaying || known) out("why").innerHTML = SWEEP_SAY.replayed(r, known ? known.fingerprint === r.fingerprint : true);
    if (why && !replaying) out("why").textContent = why.violation;
    if (!known) {
      runs[i] = r;
      cells[i]!.className = `${r.passed ? "ok" : "bad"} pick`;
    }
  }

  async function sweepAll(v: SweepVariant) {
    const id = ++sweepId;
    // A look at a seed of the last sweep, still running, no longer has a cell to draw in.
    lookId++;
    hold(replay, false);
    variant = v;
    root.dataset.variant = v;
    root.setAttribute("data-busy", "");
    runs = [];
    pick(null);
    for (const c of cells) c.className = "";
    out("which").innerHTML = SWEEP_SAY.hint;
    out("why").textContent = "";
    const t0 = performance.now();
    for (let k = 0; k < SWEEP.seeds; k += SWEEP.chunk) {
      out("say").innerHTML = SWEEP_SAY.running(k, SWEEP.seeds);
      let res;
      try {
        res = await call<SweepRun>(sweepRequest(v, SWEEP.from + k, Math.min(SWEEP.chunk, SWEEP.seeds - k)));
      } catch (error) {
        if (id !== sweepId) return;
        out("say").innerHTML = SWEEP_SAY.failed(problem(error));
        root.removeAttribute("data-busy");
        return;
      }
      if (id !== sweepId) return;
      res.result.runs.forEach((r, j) => {
        runs[k + j] = r;
        cells[k + j]!.className = r.passed ? "ok" : "bad";
      });
      setHTML(out("stats"), sweepStats(sweepTally(runs.filter((r): r is SweepSeed => !!r))));
    }
    const tally = sweepTally(runs as SweepSeed[]);
    out("say").innerHTML = SWEEP_SAY.done(v, tally, performance.now() - t0);
    root.removeAttribute("data-busy");
    // With the bug in, open the first seed it failed, the way a developer would.
    const first = runs.findIndex((r) => r && !r.passed);
    if (first >= 0) void look(first, false);
  }

  segmented(root, "variant", (v) => void sweepAll(v as SweepVariant));
  $(root, "[data-again]").addEventListener("click", () => void sweepAll(variant));
  grid.addEventListener("click", (e) => {
    const i = cells.indexOf(e.target as HTMLElement);
    if (i >= 0) void look(i, false);
  });
  replay.addEventListener("click", () => {
    if (!blocked(replay) && picked !== null) void look(picked, true);
  });
  // The keyboard's way into the grid: step through the failing seeds (or, with none, through them all).
  next.addEventListener("click", () => {
    const from = picked ?? -1;
    const failing = runs.map((r, i) => (r && !r.passed ? i : -1)).filter((i) => i >= 0);
    const pool = failing.length ? failing : cells.map((_, i) => i);
    const i = pool.find((i) => i > from) ?? pool[0]!;
    void look(i, false);
  });
}
