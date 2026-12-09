# asupersync.com

The site for asupersync, the cancel-correct async runtime for Rust. The home page opens on a busy server cancelled mid-flight, shows the projects built on asupersync and its downloads (`src/chapters/adoption.ts`, counted by hand from GitHub and crates.io, with the date), sets its guarantees beside what tokio leaves to you, and makes the case in eight chapters: regions, cancellation, obligations, the lab, actors, the stack, proof, and getting started. `/start/` is the on-ramp, from `cargo add` to a lab test that replays, and `/atp/` is the ATP file-transfer tool, with a picture sent through RaptorQ in the page.

Each figure is tagged with where its numbers come from:

- **Runs in your browser.** The figure calls asupersync's deterministic lab runtime (`LabRuntime`), compiled to WebAssembly and run in a Web Worker. These are:
  - the hero: up to 256 requests, each in a region of its own, with the server cancelled mid-flight, drawn on a canvas;
  - the timeline, the race, hedged requests (latency histograms of the same requests with and without a backup call);
  - the budget, the leak, the schedule search, the seeds;
  - every word arrives: the opening of *A Tale of Two Cities* (or the visitor's own words) sent word by word through one channel by two writers, a one-step `send` raced against a tick with `combinator::Select` (which drops the loser, as `tokio::select!` does) and `reserve`, then `send`;
  - every seed, every oracle: 512 seeds of a small server under the lab's `ChaosConfig` and a chaos task that cancels requests mid-flight, each run judged by every oracle, with and without a planted bug (one missing lease abort), and any seed replayed on demand;
  - a circuit breaker through an outage, run without and with the breaker;
  - a supervised GenServer, its clients and a monitor, crashed when the visitor says, drawn as a sequence chart;
  - the supervisor;
  - RaptorQ: a 160 × 120 picture (`static/fountain.rgb`, raw RGB) encoded, some of its symbols lost and decoded byte for byte, or a picture of the visitor's own, scaled in the tab and never sent anywhere.
- **From the record.** The figure draws what the build read from the repository: the module map, the ecosystem map, the Lean and TLA+ results, the test counts, and ATP's measurements against rsync.

The code shown under live figures is the engine's own source, between `// site:begin` markers. The examples on `/start/` are the release's `examples/` files.

The figures run the lab runtime, not the Browser Edition. `@asupersync/browser` is a separate package (a release candidate, not on npm) and nothing here depends on it.

## Build and preview

Run these in `web/` with Bun, a checkout of asupersync beside this repository (or `ASUPERSYNC_ROOT=<path>`), and the toolchain that checkout pins.

```sh
bun install --frozen-lockfile
bun run engine      # asupersync v0.7.0 + engine/wasi.patch → engine/dist/asup-web.wasm (wasm32-wasip1)
bun run build       # write out/, then check it
bun run stills      # draw the share images from the built pages (needs Chrome), then build again
bun run dev         # serve out/ through the Worker on http://127.0.0.1:8803
```

`bun run engine` copies the released `v0.7.0` tag out of the asupersync checkout with `git archive`, applies `engine/wasi.patch`, and builds `engine/` through `rch` when it is installed. The copy goes to a directory under `engine/target/` named for its tag, commit and patch (so a moved tag or an edited patch gets a fresh copy), and `engine/target/asupersync` links to it. The engine's stamp records the same three, plus a hash of the engine's own sources; the site's build warns when they have moved on and names the release the engine runs on the page. The patch makes the lab runtime constructible on wasm32. Without it, `LabRuntime::new` builds a wall clock it never uses, which panics on wasm32, and opening a child region under WASI reaches `js_sys::Date::now()`. The patch has three small, behavior-preserving changes. The build skips it once it is already in the sources, so after an upstream release with the fix, the tag in `engine/build.sh` is the only thing to bump.

`bun run build` does the following:
- runs the engine once in Bun to record the state each live figure opens on;
- reads the counts from the asupersync checkout (`src/facts.ts`), and stops if a pattern no longer matches;
- reads the code and tables from the release tag;
- writes the pages;
- runs `src/check.ts`, which fails if a page, link target, asset or share image is missing, or the wrong size.

The build also stops if a recorded run contradicts the page. Examples:
- an oracle failing or an obligation leaking in the hero's run, or its cancel finding nothing in flight;
- hedging not cutting p99;
- the breaker not opening during the outage and closing after it;
- a GenServer run failing an oracle or leaking a reply, or the recorded one not crashing and restarting exactly once;
- the leak not caught, or the mutex fix failing a schedule;
- the RaptorQ decode failing, or returning other bytes than the picture's;
- reserve-then-send losing a word or delivering out of order, or the dropped send losing none;
- the correct code failing any seed of the sweep, or the planted bug failing none, more than a quarter, or one without `obligation_leak`.

`bun run stills` draws the share images from the built pages: the hero's recorded run at the height of its drain, the guide's code, and the RaptorQ picture as it arrived and as it was rebuilt, over the strip of packets sent with the lost ones marked.

`bun run test` type-checks and runs the engine tests. `bun run smoke [origin]` checks a running copy in Chrome, by default https://asupersync.com:
- status codes;
- the old site's addresses;
- the engine's headers and caching;
- no sideways scroll and no scrolling code box, on a desktop and a phone;
- that each live figure runs when its control is used.

For the hero, smoke checks that rerunning the build's inputs reproduces its trace hash.

`bun run perf [origin]` measures load, scroll and idle on a desktop and on a throttled phone.

## Layout

| Path | Holds |
| --- | --- |
| `engine/` | The WASI command that runs the lab runtime: `src/main.rs` (one JSON request in, one JSON response out), `build.sh`, `wasi.patch` |
| `src/facts.ts` | Counts and tables read from the asupersync repository at build time |
| `src/scenes.ts` | Each live figure's request and the shape of its response, shared by the build, the page and the tests |
| `src/views.ts`, `src/heromap.ts`, `src/gantt.ts` | The markup and messages of the live figures, written by the build for the first state and by the page for each run; `heromap.ts` also draws the hero as batches of circles, which the build writes as the SVG still the page opens on and the page draws on its canvas |
| `src/home.ts`, `src/chapters/` | The home page: the hero, the numbers, the projects built on asupersync (`adoption.ts`), tokio beside asupersync, then one module per chapter |
| `src/guide.ts`, `src/atp.ts` | `/start/`, the 404 page, and `/atp/` |
| `src/figures/`, `src/client/` | The page's scripts: one module per live figure, loaded as it nears the screen, and the engine worker |
| `src/wasi.ts` | The WASI shim that runs the engine, in the worker and in the build |
| `static/` | The stylesheets, the script every page shares, the icon, and the RaptorQ figure's picture (`fountain.rgb`: 160 × 120, raw RGB, cropped from the repository's illustration) |
| `worker.js`, `wrangler.jsonc` | The Cloudflare Worker that serves `out/`: the www redirect, the old site's addresses, the engine's content type, and year-long caching for `/assets/` |

## The old site's addresses

`worker.js` sends the previous site's pages to their new places with a 301:
- `/showcase`, `/architecture`, `/getting-started` and `/glossary` go to their new pages;
- `/spec-explorer?doc=…` goes to the same document in the repository on GitHub;
- the old share-image paths go to the new images.

Browsers keep the `#fragment` across a redirect. `static/site.js` maps the old section names to the sections that cover the same ground now, so `/showcase#region-tree` lands on the regions chapter.

## Publish

`bun run deploy` rebuilds the site and publishes it to the Worker in `wrangler.jsonc`, on the asupersync.com custom domain. Run `bun run smoke` afterwards.
