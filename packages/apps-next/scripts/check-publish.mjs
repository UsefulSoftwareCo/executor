import { readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
// external: npm leaves npm_config_tag unset both with no --tag and with --tag latest, and then publishes as latest whatever publishConfig says, so only an explicit --tag next passes.
const tag = process.env.npm_config_tag;
if (!/^2\.\d+\.\d+-next\.\d+$/u.test(manifest.version) || tag !== "next") {
  throw new Error("Publish apps 2 as 2.x.y-next.N with --tag next only: never latest, never beta.");
}
