/**
 * Code the page shows from the engine itself: the lines of engine/src/main.rs between
 * `// site:begin <name>` and `// site:end`, without the stretches between `// site:skip` and
 * `// site:resume`, dedented. What the page shows is what the engine runs; a missing marker stops the build.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const main = readFileSync(join(resolve(import.meta.dir, ".."), "engine/src/main.rs"), "utf8").split("\n");

export function snippet(name: string): string {
  const start = main.findIndex((l) => l.trim() === `// site:begin ${name}`);
  const end = main.findIndex((l, i) => i > start && l.trim() === "// site:end");
  if (start < 0 || end < 0) throw Error(`engine-code: no site:begin ${name} … site:end in engine/src/main.rs`);
  const kept: string[] = [];
  let skipping = false;
  for (const line of main.slice(start + 1, end)) {
    if (line.trim() === "// site:skip") skipping = true;
    else if (line.trim() === "// site:resume") skipping = false;
    else if (!skipping) kept.push(line);
  }
  const indent = Math.min(...kept.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length));
  return kept.map((l) => l.slice(indent)).join("\n");
}
