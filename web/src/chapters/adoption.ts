/**
 * Built on asupersync: the open-source projects that run on it, and its downloads.
 *
 * PROJECTS is every public, non-fork Rust repository under github.com/Dicklesworthstone whose default branch's
 * Cargo.lock has the `asupersync` package, or whose Cargo.toml declares it as a dependency; asupersync itself is
 * left out. Stars and the crates.io counts were read on 7 December 2026 (`gh repo list`, `gh api …/Cargo.lock`,
 * and crates.io's `/api/v1/crates/asupersync`). Update them together, and the date with them.
 */
import { escape } from "../layout";
import { copy, icon } from "../parts";

export const COUNTED_ON = "7 December 2026";
/** asupersync on crates.io: all-time downloads, and the last 90 days. */
export const DOWNLOADS = { total: 430_560, recent: 140_633 };

type Category = "agent" | "data" | "science" | "sim" | "apps";
export const CATEGORIES: [Category, string, string][] = [
  ["agent", "AI agent tooling", "#4fd6ff"],
  ["data", "Data and search", "#5b9bff"],
  ["science", "ML and science", "#a98bff"],
  ["apps", "Apps, media and devices", "#4ade80"],
  ["sim", "Simulation and industry", "#ffb547"],
];

/** [repository, stars, category]. */
export const PROJECTS: [string, number, Category][] = [
  ["pi_agent_rust", 2048, "agent"],
  ["coding_agent_session_search", 1333, "agent"],
  ["beads_rust", 1181, "agent"],
  ["franken_ocr", 350, "science"],
  ["frankentui", 304, "apps"],
  ["mcp_agent_mail_rust", 303, "agent"],
  ["frankensqlite", 253, "data"],
  ["meta_skill", 218, "agent"],
  ["skillranker", 150, "agent"],
  ["frankensonos", 141, "apps"],
  ["frankenterm", 128, "agent"],
  ["eidetic_engine_cli", 119, "agent"],
  ["xf", 118, "data"],
  ["franken_markdown", 112, "apps"],
  ["frankensearch", 99, "data"],
  ["franken_whisper", 99, "science"],
  ["franken_surveillance_system", 99, "apps"],
  ["flywheel_connectors", 98, "agent"],
  ["frankensim", 87, "sim"],
  ["remote_compilation_helper", 72, "agent"],
  ["franken_firmware", 62, "apps"],
  ["frankengit", 54, "data"],
  ["franken_lean", 51, "science"],
  ["franken_tts", 49, "science"],
  ["franken_doppler_finder", 47, "science"],
  ["fastmcp_rust", 42, "agent"],
  ["franken_engine", 36, "apps"],
  ["frankengraphdb", 35, "data"],
  ["rano", 33, "agent"],
  ["franken_accounting", 32, "data"],
  ["franken_node", 31, "apps"],
  ["toon_rust", 30, "agent"],
  ["franken_manim", 30, "apps"],
  ["fastapi_rust", 28, "apps"],
  ["dwarf_fortress_mcp", 27, "agent"],
  ["franken_numpy", 26, "science"],
  ["vibe_cockpit", 26, "agent"],
  ["frankenfs", 25, "data"],
  ["frankenpandas", 22, "science"],
  ["frankenscipy", 20, "science"],
  ["frankentorch", 17, "science"],
  ["jeffs_math_explainer_videos", 16, "apps"],
  ["franken_agent_detection", 15, "agent"],
  ["rust_scriptbots", 14, "sim"],
  ["frankenlife", 14, "sim"],
  ["frankenjax", 14, "science"],
  ["franken_remote", 11, "apps"],
  ["franken_manim_hoeffding_explainer", 11, "apps"],
  ["sqlmodel_rust", 8, "data"],
  ["franken_nlp", 7, "science"],
  ["franken_snowflake", 7, "agent"],
  ["franken_robotics", 7, "sim"],
  ["franken_chemistry", 4, "sim"],
  ["frankensympy", 4, "science"],
  ["franken_mining", 3, "sim"],
  ["franken_forestry", 2, "sim"],
  ["franken_pipelines", 1, "sim"],
  ["franken_concrete", 1, "sim"],
  ["franken_aggregates", 1, "sim"],
  ["franken_waste_management", 1, "sim"],
  ["franken_oil_refining", 0, "sim"],
  ["franken_railroads", 0, "sim"],
  ["franken_deathcare", 0, "sim"],
];

/** The projects the section shows as cards, with what each one is. */
const FEATURED: [repository: string, name: string, what: string][] = [
  ["pi_agent_rust", "pi_agent_rust", "A native AI coding agent CLI, written in Rust with zero unsafe code."],
  ["coding_agent_session_search", "cass", "Indexes and searches coding-agent history from 30+ providers into one timeline."],
  ["beads_rust", "beads_rust", "A local-first issue tracker for AI agents: SQLite underneath, JSONL in git."],
  ["franken_ocr", "FrankenOCR", "Pure-Rust, CPU-only OCR on a 3B mixture-of-experts vision-language model."],
  ["frankentui", "FrankenTUI", "A terminal UI kernel: diff-based rendering, pane workspaces, WebGPU backends."],
  ["mcp_agent_mail_rust", "MCP Agent Mail", "Coordination for agent swarms: messaging, inboxes, file locks, a Git-backed archive."],
  ["frankensqlite", "FrankenSQLite", "SQLite rebuilt in Rust with MVCC concurrent writers and RaptorQ self-healing."],
  ["meta_skill", "meta_skill", "Skill management for AI agents, with semantic search and bandit-tuned suggestions."],
  ["frankenterm", "FrankenTerm", "A swarm-native terminal platform for AI coding agents, with a JSON and MCP robot API."],
  ["eidetic_engine_cli", "Eidetic Engine", "Durable, explainable, local-first memory for coding agents."],
  ["frankensearch", "FrankenSearch", "Two-tier hybrid local search: instant embeddings, refined by MiniLM, fused with BM25."],
  ["franken_whisper", "FrankenWhisper", "Speech recognition on an in-process, pure-Rust Whisper engine."],
];

const repoUrl = (name: string) => `https://github.com/Dicklesworthstone/${name}`;
const fmt = (n: number) => n.toLocaleString("en-US");
const colour = (c: Category) => CATEGORIES.find(([k]) => k === c)![2];
export const totalStars = PROJECTS.reduce((s, [, n]) => s + n, 0);
/** "430,000+": a count rounded down to a round number, so the page is never ahead of the truth. */
export const atLeast = (n: number, step = 10_000) => `${fmt(Math.floor(n / step) * step)}+`;

/**
 * Every project around asupersync, one sector per category: a dot per project, sized by its stars, on a spoke
 * from the centre. The best-known carry their names.
 */
function constellation() {
  const W = 960,
    H = 560,
    cx = W / 2,
    cy = H / 2;
  const total = PROJECTS.length;
  let at = -Math.PI / 2 - Math.PI / 5;
  const spokes: string[] = [];
  const dots: string[] = [];
  const labels: string[] = [];
  const arcs: string[] = [];
  const named = (stars: number) => stars >= 200;
  for (const [cat, name, col] of CATEGORIES) {
    const members = PROJECTS.filter(([, , c]) => c === cat);
    const sweep = (members.length / total) * Math.PI * 2;
    const pad = 0.06;
    // The category's name, outside its arc.
    const mid = at + sweep / 2;
    // Centred on its point, so a name on the left or right side never runs off the picture.
    const lx = cx + Math.cos(mid) * 330;
    const ly = cy + Math.sin(mid) * 258;
    arcs.push(`<text class="cn-cat" x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" fill="${col}">${escape(name)} · ${members.length}</text>`);
    // The named projects spread evenly across the sector, the rest filling the slots between them.
    const big = members.filter(([, s]) => named(s));
    const small = members.filter(([, s]) => !named(s));
    const slots: (typeof members)[number][] = new Array(members.length);
    big.forEach((m, k) => (slots[Math.min(members.length - 1, Math.round(((k + 0.5) * members.length) / big.length - 0.5))] = m));
    for (let i = 0, j = 0; i < members.length; i++) if (!slots[i]) slots[i] = small[j++]!;
    slots.forEach(([repo, stars], i) => {
      const a = at + pad + ((sweep - 2 * pad) * (i + 0.5)) / members.length;
      // Named projects on the outer ring, their names pointing outward; the others on two inner rings.
      const ring = named(stars) ? 206 : [122, 162][i % 2]!;
      const x = cx + Math.cos(a) * ring;
      const y = cy + Math.sin(a) * ring * 0.9;
      const r = 3.2 + Math.sqrt(stars) * 0.36;
      spokes.push(`<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${col}" stroke-opacity="0.16"/>`);
      // A picture, not a menu: each project is linked from its card or chip below, so the dots carry only a title.
      dots.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" fill-opacity="0.85"><title>${escape(repo)}: ${fmt(stars)} stars</title></circle>`);
      if (named(stars)) {
        const c = Math.cos(a);
        const s = Math.sin(a);
        labels.push(
          `<text class="cn-name" x="${(x + c * (r + 7)).toFixed(1)}" y="${(y + s * (r + 7) + 4.5).toFixed(1)}" text-anchor="${c > 0.3 ? "start" : c < -0.3 ? "end" : "middle"}">${escape(FEATURED.find(([f]) => f === repo)?.[1] ?? repo)}</text>`,
        );
      }
    });
    at += sweep;
  }
  return `<svg class="cn" viewBox="0 0 ${W} ${H}" role="img" aria-label="${PROJECTS.length} open-source projects built on asupersync, grouped by kind, each sized by its GitHub stars">
<defs><radialGradient id="cn-glow"><stop offset="0" stop-color="#5b9bff" stop-opacity="0.55"/><stop offset="1" stop-color="#5b9bff" stop-opacity="0"/></radialGradient></defs>
<circle cx="${cx}" cy="${cy}" r="110" fill="url(#cn-glow)"/>
${spokes.join("")}
<circle cx="${cx}" cy="${cy}" r="56" class="cn-core"/><text class="cn-core-t" x="${cx}" y="${cy + 5}" text-anchor="middle">asupersync</text>
${dots.join("")}${labels.join("")}${arcs.join("")}</svg>`;
}

export function adoption() {
  const byStars = (repo: string) => PROJECTS.find(([r]) => r === repo)!;
  const cards = FEATURED.map(([repo, name, what]) => {
    const [, stars, cat] = byStars(repo);
    return `<li class="reveal" style="--cat:${colour(cat)}"><a href="${repoUrl(repo)}"><span class="bo-top"><b>${escape(name)}</b><span class="bo-stars">${icon("star")}${fmt(stars)}</span></span><span class="bo-what">${copy(what)}</span><span class="bo-repo">${escape(repo)}${icon("out")}</span></a></li>`;
  }).join("");
  const rest = PROJECTS.filter(([r]) => !FEATURED.some(([f]) => f === r))
    .map(([repo, stars, cat]) => `<a href="${repoUrl(repo)}" style="--cat:${colour(cat)}">${escape(repo)}${stars ? `<small>${fmt(stars)}</small>` : ""}</a>`)
    .join("");
  const tile = (big: string, label: string, small: string) => `<li><b>${big}</b><strong>${escape(label)}</strong><span>${escape(small)}</span></li>`;
  return `<section class="sec adopt-sec" id="built-on" aria-labelledby="built-on-title"><div class="wrap">
<div class="sec-head wide reveal"><div><p class="kick small"><span class="joint on" aria-hidden="true"></span>In production</p><h2 class="d3" id="built-on-title">The engine under <em class="g">the FrankenSuite</em>.</h2><p class="kicker">${copy(
    `${PROJECTS.length} open-source projects run on asupersync, from AI coding-agent tools that tens of thousands of developers use every day to a SQLite with concurrent writers, a terminal UI kernel, pure-Rust OCR, speech and search, and a bench of scientific and industrial simulators.`,
  )}</p></div></div>
<ul class="bo-tiles reveal">${tile(atLeast(DOWNLOADS.total), "downloads on crates.io", "all time")}${tile(atLeast(DOWNLOADS.recent), "in the last 90 days", `${Math.floor((DOWNLOADS.recent / DOWNLOADS.total) * 100)}% of the all-time total`)}${tile(String(PROJECTS.length), "projects built on it", "open source, on GitHub")}${tile(atLeast(totalStars, 1000), "GitHub stars", "between those projects")}</ul>
<div class="bo-map reveal">${constellation()}<ul class="bo-key" aria-hidden="true">${CATEGORIES.map(([, name, col]) => `<li><i style="background:${col}"></i>${escape(name)}</li>`).join("")}</ul></div>
<ul class="bo-cards">${cards}</ul>
<div class="bo-rest reveal"><p class="micro">And ${PROJECTS.length - FEATURED.length} more</p><div class="bo-chips">${rest}</div></div>
<p class="bo-note">${copy(`Every public repository under [Dicklesworthstone](https://github.com/Dicklesworthstone) whose lockfile or manifest names asupersync, with its GitHub stars, counted on ${COUNTED_ON}; downloads from crates.io the same day.`)}</p>
</div></section>`;
}
