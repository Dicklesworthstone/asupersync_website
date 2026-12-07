/** The page's handle on the engine worker. Nothing loads until a figure first asks for a run. */
export interface Config {
  wasm: string;
  worker: string;
  /** The hero's recorded run, which the hero plays when it first comes into view. */
  hero: string;
}
export const config: Config = JSON.parse(document.getElementById("as-config")?.textContent ?? "{}");

let worker: Worker | undefined;
let next = 0;
/** True once the engine has answered; until then a call also pays for the download. */
export let warm = false;
const waiting = new Map<number, { resolve: (v: { result: any; ms: number }) => void; reject: (e: Error) => void }>();

function start() {
  const w = new Worker(config.worker, { type: "module" });
  w.onmessage = (e: MessageEvent<{ id: number; result?: unknown; ms?: number; error?: string }>) => {
    const pending = waiting.get(e.data.id);
    if (!pending) return;
    waiting.delete(e.data.id);
    if (e.data.error !== undefined) pending.reject(Error(e.data.error || "The engine stopped."));
    else {
      warm = true;
      pending.resolve({ result: e.data.result, ms: e.data.ms ?? 0 });
    }
  };
  // The worker itself failed (its script didn't load, say). Drop it, so the next call starts a fresh one
  // instead of posting to a worker that will never answer.
  w.onerror = (e) => {
    e.preventDefault();
    w.terminate();
    if (worker === w) worker = undefined;
    warm = false;
    for (const pending of waiting.values()) pending.reject(Error(e.message ? `The engine's worker stopped: ${e.message}` : "The engine's worker didn't start."));
    waiting.clear();
  };
  return w;
}

/** Sends one request to the engine. A rejection's message is a sentence a figure can show as it is. */
export function call<T = any>(request: { op: string; [k: string]: unknown }): Promise<{ result: T; ms: number }> {
  worker ??= start();
  const id = ++next;
  const w = worker;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.postMessage({ id, wasm: config.wasm, op: request.op, text: JSON.stringify(request) });
  });
}

/**
 * Runs requests one after another per figure: a newer request replaces one still waiting, so dragging a
 * slider runs the engine for where it stopped, not for every value it passed. A request settles with null
 * when a newer one was made before its result came back (whether it ran or not): only the newest result is
 * ever drawn, and the figure stays busy until it is.
 */
export function latest<T>() {
  let running = false;
  let queued: { request: { op: string; [k: string]: unknown }; settle: (v: { result: T; ms: number } | null) => void; fail: (e: Error) => void } | null = null;
  const pump = async () => {
    if (running || !queued) return;
    running = true;
    const job = queued;
    queued = null;
    try {
      const res = await call<T>(job.request);
      job.settle(queued ? null : res);
    } catch (error) {
      if (queued) job.settle(null);
      else job.fail(error instanceof Error ? error : Error(String(error)));
    } finally {
      running = false;
      void pump();
    }
  };
  return (request: { op: string; [k: string]: unknown }) =>
    new Promise<{ result: T; ms: number } | null>((settle, fail) => {
      queued?.settle(null);
      queued = { request, settle, fail };
      void pump();
    });
}
