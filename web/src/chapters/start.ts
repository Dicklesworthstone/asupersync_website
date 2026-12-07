/** Chapter 7: install it, write a first program, and the map from tokio. */
import { codebox } from "../code";
import * as facts from "../facts";
import { escape } from "../layout";
import { chapterClose, chapterOpen, copy, figure, icon, section, type Chapter } from "../parts";

const chapter: Chapter = {
  id: "start",
  label: "Get started",
  short: "Start",
  colour: "#6cc8f7",
  title: "From cargo add to *quiescence*.",
  thesis:
    "Asupersync builds on stable Rust 1.95 with edition 2024. The on-ramp starts with `#[main]` and ends with a lab test that catches a leaked permit; each step is a complete program in the repository's `examples/`.",
  sections: [
    ["install", "Install"],
    ["first", "A first program"],
    ["from-tokio", "Coming from tokio"],
  ],
};

/** The tokio primitives the page maps, by their first column in the README's table. */
const MAPPED = ["`tokio::spawn(fut)`", "`tokio::select!`", "`tokio::sync::mpsc::channel(n)`", "`tokio::sync::Mutex`", "`tokio::time::timeout(dur, fut)`", "`FuturesUnordered` / `join_all` over borrowed data"];

/** A README table cell as page text: code spans kept, escaped pipes unescaped, links reduced to their words. */
const cell = (s: string) => copy(s.replaceAll("\\|", "|").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));

export function tokioMap(rows = MAPPED) {
  const table = facts.releaseTable("### Concept Mapping");
  return rows
    .map((first) => {
      const row = table.find((r) => r[0] === first);
      if (!row) throw Error(`start: the README's concept mapping has no row ${first}`);
      // The difference column, to its first sentence: the page keeps it to a line or two.
      const why = row[2]!.split(/(?<=\.)\s/)[0]!;
      return `<li><span class="tm-tokio">${cell(row[0]!)}</span><span class="tm-ours">${cell(row[1]!)}</span><span class="tm-why">${cell(why)}</span></li>`;
    })
    .join("");
}

function install() {
  const toml = `[dependencies]\nasupersync = "${facts.version}"`;
  return section({
    id: "install",
    eyebrow: "Install",
    title: "One line in *Cargo.toml*.",
    kicker: `Version ${facts.version} is on crates.io, released ${facts.release.date}. The default features give you the runtime, the macros, the lab and the service protocols; TLS, the databases, QUIC and HTTP/3 are features you turn on.`,
    layout: "split",
    body: `${codebox({ label: "Cargo.toml", source: toml, lang: "toml" })}${codebox({ label: "or, from a shell", source: "cargo add asupersync", lang: "toml" })}`,
  });
}

function first() {
  const level2 = facts.atRelease("examples/onramp_level2.rs");
  const body = facts.between(level2, "use asupersync", "assert_eq!(sum, 6);") + "\n}";
  return section({
    id: "first",
    eyebrow: "A first program",
    title: "Fan out, *join everything*.",
    kicker:
      "Level 2 of the on-ramp: a scope with a poll budget, three tasks spawned into it through a `JoinSet`, and a join that returns only when all three are done. Nothing here can outlive `main`.",
    body: figure({
      name: "first",
      todo: "examples/onramp_level2.rs, as released",
      body: codebox({ label: "examples/onramp_level2.rs", source: body, lang: "rust" }),
      note: `From the ${facts.release.tag} tag. Level 0 is a bare \`#[main]\`; level 1 makes budgets and outcomes explicit; level 3 adds two-phase sends and a lab test that catches a leaked permit.`,
    }),
    more: ["The whole on-ramp", "/start/#onramp"],
  });
}

function fromTokio() {
  return section({
    id: "from-tokio",
    eyebrow: "Coming from tokio",
    title: "The concepts *map*.",
    kicker: "The APIs differ on purpose: asupersync trades implicit convenience for explicit cancel-correctness. The ideas carry over one for one.",
    body: `${figure({
      name: "tokio-map",
      todo: "Six primitives you use daily, and their counterparts",
      className: "fig-map",
      body: `<div class="tmap-head" aria-hidden="true"><span>tokio</span><span>asupersync</span><span>The difference</span></div><ul class="tokmap">${tokioMap()}</ul>`,
      note: `From the concept mapping in the ${facts.release.tag} README, which has ${facts.releaseTable("### Concept Mapping").length} rows.`,
    })}
<div class="start-end"><a class="btn go" href="/start/">The full guide${icon("right")}</a><a class="btn" href="https://docs.rs/asupersync">${escape("API docs on docs.rs")}${icon("out")}</a></div>`,
  });
}

export const start = {
  chapter,
  render: () => [chapterOpen(chapter), install(), first(), fromTokio(), chapterClose].join("\n"),
};
