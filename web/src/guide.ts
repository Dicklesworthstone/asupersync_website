/** /start/: install, the on-ramp's four programs, a lab test, the map from tokio, and the 404 page. */
import { codebox, highlight } from "./code";
import * as facts from "./facts";
import { escape, repo } from "./layout";
import { copy, icon } from "./parts";

/** An example program as released, whole, from its first `use` to the end: the doc header is left off. */
function example(file: string): string {
  const lines = facts.atRelease(`examples/${file}.rs`).trimEnd().split("\n");
  const at = lines.findIndex((l) => l.startsWith("use "));
  if (at < 0) throw Error(`guide: examples/${file}.rs has no use line`);
  return lines.slice(at).join("\n");
}

/** Features worth knowing, checked against the release's Cargo.toml. */
const FEATURES: [name: string, what: string][] = [
  ["tls", "TLS through rustls with the ring provider (`tls-core` for no ring)"],
  ["postgres", "The PostgreSQL client"],
  ["mysql", "The MySQL client"],
  ["sqlite", "The SQLite client"],
  ["quic", "The native QUIC stack"],
  ["http3", "HTTP/3 over native QUIC"],
  ["io-uring", "The io_uring reactor on Linux"],
  ["metrics", "Metrics and the OpenTelemetry exporters"],
  ["tracing-integration", "Spans and events through `tracing`"],
  ["tower", "Adapters for `tower` services"],
  ["zstd", "The in-house Zstandard codec"],
];
for (const [f] of FEATURES) if (!facts.releaseFeatures.has(f)) throw Error(`guide: ${facts.release.tag} has no cargo feature "${f}"`);

const HABITS: [string, string][] = [
  ["Check in long loops.", "`cx.checkpoint()?` is where a cancel is seen. Any `.await` on a runtime primitive checks too; a loop that never awaits needs one."],
  ["Ask `cx` for the time.", "`cx.now()` instead of `Instant::now()`, so the lab can run the same code on virtual time."],
  ["Ask `cx` for randomness.", "`cx.random_u64()` instead of a thread-local generator, so a seed replays it."],
  ["Reserve late, commit at once.", "Hold a permit for as short a time as you can: a permit is an open obligation, and its region waits for it."],
  ["Spawn into a scope.", "There is no fire-and-forget. A task that should outlive a request belongs in a longer-lived region."],
];

const SECTIONS: [id: string, title: string, body: string][] = [
  [
    "install",
    "Install",
    `<p>${copy(`Asupersync ${facts.version} is on crates.io. It builds on stable Rust 1.95 or newer with edition 2024; only \`?\` on an \`Outcome\` needs nightly.`)}</p>
${codebox({ label: "Cargo.toml", source: `[dependencies]\nasupersync = "${facts.version}"`, lang: "toml" })}
<p>${copy("The default features give you the runtime, the macros, the lab runtime and the service protocols. Turn on the rest as you need them:")}</p>
<ul>${FEATURES.map(([f, what]) => `<li><code>${f}</code> ${copy(what)}</li>`).join("")}</ul>`,
  ],
  [
    "onramp",
    "The on-ramp",
    `<p>${copy("Four complete programs in the repository's `examples/`, each adding one idea. The code below is the released version.")}</p>
<h3>Level 0: a runtime</h3>${codebox({ label: "examples/onramp_level0.rs", source: example("onramp_level0"), lang: "rust" })}
<h3>Level 1: budgets and outcomes</h3>
<p>${copy("`main` takes a `Cx`. Budgets meet: the tighter quota wins. A result is an `Outcome`, which can also be `Cancelled` or `Panicked`.")}</p>
${codebox({ label: "examples/onramp_level1.rs", source: example("onramp_level1"), lang: "rust" })}
<h3>Level 2: owned fan-out</h3>
<p>${copy("A scope with a budget, and a `JoinSet` that owns what it spawns. `join_all` returns when every task is done.")}</p>
${codebox({ label: "examples/onramp_level2.rs", source: example("onramp_level2"), lang: "rust" })}
<h3>Level 3: two-phase effects and the lab</h3>
<p>${copy("A send in two steps, then the same reservation in a lab task with the permit forgotten on purpose. The lab's `obligation_leak` oracle catches it and names the kind.")}</p>
${codebox({ label: "examples/onramp_level3.rs", source: example("onramp_level3"), lang: "rust" })}`,
  ],
  [
    "lab-test",
    "A deterministic test",
    `<p>${copy("`run_async_under_lab` runs async code in the lab runtime under a seed. The same seed replays the same execution, and the report says whether the run ended quiescent and which invariants, if any, were violated.")}</p>
${codebox({ label: "examples/deterministic_test.rs", source: example("deterministic_test"), lang: "rust" })}`,
  ],
  [
    "habits",
    "Habits to change",
    `<ul>${HABITS.map(([h, p]) => `<li><strong>${copy(h)}</strong> ${copy(p)}</li>`).join("")}</ul>`,
  ],
  [
    "from-tokio",
    "Coming from tokio",
    `<p>${copy(`The project's own mapping, all ${facts.releaseTable("### Concept Mapping").length} rows of it. Read the right-hand column: most of the differences are the point.`)}</p>
<div class="map" role="table" aria-label="tokio primitives and their asupersync counterparts"><div class="map-row head" role="row"><span role="columnheader">tokio</span><span role="columnheader">asupersync</span></div>${facts
      .releaseTable("### Concept Mapping")
      .map((r) => {
        const strip = (s: string) => s.replaceAll("\\|", "|").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
        const code = (s: string) => [...strip(s).matchAll(/`([^`]+)`/g)].map((m) => m[1]!).join("  or  ") || strip(s);
        return `<div class="map-row" role="row"><code role="cell">${highlight(code(r[0]!), "rust")}</code><code role="cell">${highlight(code(r[1]!), "rust")}</code></div>`;
      })
      .join("")}</div>`,
  ],
  [
    "good-to-know",
    "Good to know",
    `<ul>
<li><strong>Pre-1.0.</strong> ${copy("Public items may change between minor versions; the CHANGELOG lists each behavior change. The author's own projects run on it in production.")}</li>
<li><strong>Costs per task.</strong> ${copy("Spawning and channel round trips are several times slower than tokio's; see [what it costs](/#cost).")}</li>
<li><strong>tokio crates.</strong> ${copy("`asupersync-tokio-compat` adapts hyper, tower and tokio-io traits. Crates that need tokio's runtime itself (reqwest, axum, tonic) stay behind a separately managed boundary.")}</li>
<li><strong>In the browser.</strong> ${copy("The Browser Edition packages are a release candidate and not yet on npm. The figures on this site run the lab runtime compiled to WebAssembly, which is a different thing.")}</li>
<li><strong>License.</strong> ${copy("MIT, with an OpenAI/Anthropic rider: see [LICENSE](" + repo + "/blob/main/LICENSE).")}</li>
</ul>
<p class="note">${copy(`The [repository](${repo}) has the rest: the design documents, ${facts.examples} examples, the error-code runbooks and the benchmark harness.`)}</p>`,
  ],
];

export const guideNav = SECTIONS.map(([id, t]) => `<li><a href="#${id}">${escape(t)}</a></li>`).join("");

const PATH: [id: string, title: string, what: string][] = [
  ["install", "Install", "One line, stable Rust 1.95+"],
  ["onramp", "Climb the on-ramp", "Four programs, `#[main]` to the lab"],
  ["lab-test", "Write a lab test", "Same seed, same execution"],
  ["habits", "Change five habits", "Checkpoints, time, randomness"],
  ["from-tokio", "Map from tokio", "Every primitive, side by side"],
];

export const guide = `<header class="page-head"><div class="lattice" aria-hidden="true"></div><div class="wrap"><p class="kick"><span class="joint on" aria-hidden="true" style="--chapter:#6cc8f7"></span>Get started</p><h1 class="d2">From <em class="g">cargo add</em> to quiescence.</h1><p class="lede">${copy(
  "Install it, climb the four-step on-ramp, write a test that replays, and map what you know from tokio. Every program here is a complete file from the release.",
)}</p>
<ol class="path">${PATH.map(([id, t, what], i) => `<li><a href="#${id}"><span class="path-n">${i + 1}</span><b>${escape(t)}</b><span class="path-what">${copy(what)}</span></a></li>`).join("")}</ol></div></header>
<div class="wrap doc"><nav class="toc" aria-label="On this page"><p class="micro">On this page</p><ol>${guideNav}</ol></nav><article class="prose">${SECTIONS.map(
  ([id, t, body]) => `<section aria-labelledby="${id}"><h2 id="${id}">${escape(t)}</h2>${body}</section>`,
).join("")}
<div class="btnrow guide-end"><a class="btn go" href="${repo}">${icon("star")}Star on GitHub</a><a class="btn" href="/">${icon("left")}Back to the overview</a></div></article></div>`;

export const missing = `<section class="missing"><div class="wrap"><p class="kick"><span class="joint on" aria-hidden="true"></span>404</p><h1 class="d2">No region <em class="g">here</em>.</h1><p class="lede">The address may be mistyped, or the page may have moved when the site was rebuilt.</p><div class="cta"><a class="btn go" href="/">${icon("left")}The overview</a><a class="btn" href="/start/">Get started</a></div></div></section>`;
