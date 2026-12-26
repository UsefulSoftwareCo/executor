import { Effect } from "effect";
import type { CliDriver } from "@executor-js/lab";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

const index = `import { array, defineApp, object, query, router, string, type QueryContext } from "apps";
import { managedBrowserSession } from "apps/browser";

const browser = managedBrowserSession({ url: "https://example.com/", hosts: ["https://api.example.com"] });
const requirements = { app: { accounts: { browser: browser.provider.many() } } };
const profiles = query(
  { description: "List linked browser profiles", input: object({}), output: array(string()) },
  async ({ app }: QueryContext<typeof requirements>) => app.accounts.browser.map((account) => account.id),
);

export default defineApp(requirements, { tools: router({ profiles }) });
`;

export const openedProfile = async (page: Page, app: string) => {
  await page.waitForURL(`**/apps/${app}/browser#profile=*`);
  return new URL(page.url()).hash.replace("#profile=", "");
};

export const addWebsite = (cli: CliDriver, name: string) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name,
      deploy: true,
      files: {
        "index.ts": index,
        "package.json": `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });
