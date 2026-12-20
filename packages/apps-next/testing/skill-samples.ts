/**
 * Keep the authoring skill's code blocks equal to its compiled samples.
 *
 * A reference marks a block with `<!-- sample: samples/tools.ts#tool -->` and
 * `<!-- /sample -->`; the block between becomes the `#region tool` of that
 * file (or the whole file, with no `#tool`). The samples are typechecked as an
 * author's project (`testing/author-setup.ts`), so a quoted block compiles.
 *
 *   node packages/apps-next/testing/skill-samples.ts          rewrite the blocks
 *   node packages/apps-next/testing/skill-samples.ts --check  fail when one differs
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const skill = path.resolve(here, "..", "skills", "app-authoring");
const check = process.argv.includes("--check");

const region = (file: string, name: string | undefined) => {
  const text = readFileSync(path.join(skill, file), "utf8");
  if (name === undefined) return text.trimEnd();
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `// #region ${name}`);
  const end = lines.findIndex((line, i) => i > start && line.trim() === `// #endregion ${name}`);
  if (start === -1 || end === -1) throw new Error(`${file} has no region ${name}`);
  return lines
    .slice(start + 1, end)
    .join("\n")
    .replace(/^\n+/u, "")
    .trimEnd();
};

const block = /<!-- sample: ([^#\s]+)(?:#(\S+))? -->\n[\s\S]*?<!-- \/sample -->/gu;
const stale: Array<string> = [];
for (const name of readdirSync(skill).filter((entry) => entry.endsWith(".md"))) {
  const file = path.join(skill, name);
  const before = readFileSync(file, "utf8");
  const after = before.replace(
    block,
    (_, source: string, id: string | undefined) =>
      `<!-- sample: ${source}${id === undefined ? "" : `#${id}`} -->\n\n\`\`\`${path.extname(source).slice(1)}\n${region(source, id)}\n\`\`\`\n\n<!-- /sample -->`,
  );
  if (after === before) continue;
  if (check) stale.push(name);
  else writeFileSync(file, after);
}
if (stale.length > 0) {
  console.error(
    `These skill files quote samples that changed: ${stale.join(", ")}. Run node packages/apps-next/testing/skill-samples.ts`,
  );
  process.exit(1);
}
