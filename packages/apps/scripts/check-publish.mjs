import { readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
const tag = process.env.npm_config_tag ?? manifest.publishConfig?.tag;
if (!/^0\.0\.\d+-beta\.\d+$/.test(manifest.version) || tag !== "beta") {
  throw new Error(
    "Publish apps as 0.0.x-beta.N with --tag beta. Stable releases need an explicit policy change.",
  );
}

// external: npm hands over its registry and scope as npm_config_*, in the spelling of a variable that was already set. The registry is left out when it is the public default, two spellings can disagree, and a scope can choose a registry of its own.
const settings = (name) =>
  Object.entries(process.env).flatMap(([key, value]) =>
    key.toLowerCase() === name ? [value] : [],
  );
const registries = settings("npm_config_registry");
const rehearsal =
  registries.length > 0 &&
  registries.every((registry) => /^http:\/\/127\.0\.0\.1(?::\d+)?\/?$/u.test(registry)) &&
  settings("npm_config_scope").every((scope) => scope === "");
if (process.env.GITHUB_ACTIONS !== "true" && !rehearsal) {
  throw new Error(
    "Publish apps through the release workflow: merge the new version to main and apps-publish.yml publishes it.",
  );
}
