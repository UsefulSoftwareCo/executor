import { Effect } from "effect";
import type { CliDriver, JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { createSource } from "./hosted-apps.ts";
import { addSource } from "./notebook.ts";

const gardenIndex = `import { accountRouter, defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const plots = defineProvider({
  name: "Garden service",
  auth: {
    plot: secrets({
      label: "Garden plot",
      fields: object({ plot: string({ description: "The plot this account tends" }) }),
    }),
  },
  health: async () => {},
});

const basil = query({ description: "Pick basil from the herb plot", input: object({}) }, async () => ({ picked: "basil" }));
const tomato = query({ description: "Pick tomatoes from the vegetable plot", input: object({}) }, async () => ({ picked: "tomatoes" }));

export default defineApp({ user: { accounts: { garden: plots.many() } } }, async ({ user, signal }) => ({
  tools: await accountRouter(
    user?.accounts.garden ?? [],
    (account) => (String(account.fields.plot) === "herbs" ? router({ basil }) : router({ tomato })),
    { signal },
  ),
}));
`;

export const gardenFiles = (version: string) => ({
  "index.ts": gardenIndex,
  "package.json": `${JSON.stringify({ name: "garden", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const addGarden = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, { name: "Garden", files: gardenFiles(version), deploy: true });
  });

export const createGarden = (person: HostedPerson) =>
  createSource(person, { name: "Garden", files: gardenFiles, deploy: true });

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const connectPlot = (web: Web, plot: string, name: string) =>
  web.act(`connect the ${plot} plot as ${name}`, async (page) => {
    await page.getByRole("button", { name: "Connect new account" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Garden service" });
    await dialog.getByRole("textbox", { name: /^Plot/ }).fill(plot);
    await dialog.getByRole("button", { name: "Validate" }).click();
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill(name);
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
  });
