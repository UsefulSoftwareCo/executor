import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const roots = ["packages", "apps"];

const rules = [
  {
    allowed: ["packages/sdk/src/", "packages/apps-host/src/"],
    marker: /toolSearchIndexAt/u,
    failure:
      "A search listing indexed under an explicit target is the app host's alone, so that with new-format apps off no search is ever given one. These files index with toolSearchIndexAt outside packages/apps-host",
  },
  {
    allowed: ["packages/apps-host/src/"],
    marker: /\bunlinkedAccounts:/u,
    failure:
      "Only the app host says which of a member's accounts are not linked, so that with new-format apps off no search reports one. These files set unlinkedAccounts outside packages/apps-host",
  },
  {
    allowed: ["packages/apps-host/src/"],
    marker: /\bpartialList:/u,
    failure:
      "Only the app host says that search holds part of a member's tool list, so that with new-format apps off no search reports one. These files set partialList outside packages/apps-host",
  },
  {
    allowed: ["packages/apps-host/src/"],
    marker: /\bunavailableParts:/u,
    failure:
      "Only the app host says a part of a tool list did not list, so that with new-format apps off no search reports one. These files set unavailableParts outside packages/apps-host",
  },
  {
    allowed: ["packages/apps-host/src/"],
    marker: /\.dropListings\(/u,
    failure:
      "Only the app host drops search listings it evicted, so that with new-format apps off no search listing is dropped this way. These files call dropListings outside packages/apps-host",
  },
];

const sources = (directory: string): Array<string> =>
  readdirSync(directory).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/u.test(name) ? [path] : [];
  });

const files = roots
  .flatMap((top) => sources(join(root, top)))
  .map((path) => relative(root, path).split(sep).join("/"))
  .filter((path) => path.includes("/src/"))
  .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

const broken = rules.flatMap((rule) => {
  const offending = files
    .filter((file) => !rule.allowed.some((prefix) => file.path.startsWith(prefix)))
    .filter((file) => rule.marker.test(file.text))
    .map((file) => file.path);
  return offending.length === 0 ? [] : [`${rule.failure}: ${offending.join(", ")}.`];
});

if (broken.length > 0) {
  console.error(broken.join("\n"));
  process.exit(1);
}
console.log(
  "Only the app host gives search an explicit target or a member's unlinked accounts, and drops the listings it evicted.",
);
