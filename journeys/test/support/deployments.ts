import { Effect } from "effect";
import type { CliDriver, JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly read: <A>(
    step: string,
    action: (page: Page) => Promise<A>,
  ) => Effect.Effect<A, JourneyStepFailed>;
}

export const deploymentsIndex = `import { defineApp, defineProvider, object, plain, router, secrets, string } from "apps";

const deployment = defineProvider({
  name: "Deployment service",
  auth: {
    deployKey: secrets({
      label: "Deploy key",
      fields: object({
        url: plain(string({ title: "Deployment URL" })),
        key: string({ title: "Deploy key" }),
      }),
    }),
  },
});

export default defineApp({ user: { accounts: { deployment } } }, { tools: router({}) });
`;

export const deploymentUrl = "https://happy-otter-123.deployments.example.com";

export const addDeployments = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Deployments",
      deploy: true,
      files: {
        "index.ts": deploymentsIndex,
        "package.json": `${JSON.stringify({ name: "deployments", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });

export const connectDeployment = (web: Web) =>
  web.act("connect a deployment named Production", async (page) => {
    await page.getByRole("button", { name: "Connect new account" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Deployment service" });
    await dialog.getByRole("textbox", { name: /^Deployment URL/ }).fill(deploymentUrl);
    await dialog.getByRole("textbox", { name: /^Deploy key/ }).fill("first-key");
    await dialog.getByRole("button", { name: /^(Add|Connect) account$/ }).click();
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill("Production");
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
  });

export const openUpdateCredentials = (web: Web, dialog: string) =>
  web.act("open Update credentials from the account's menu", async (page) => {
    await page.getByRole("button", { name: "Manage Production" }).click();
    await page.getByRole("menuitem", { name: "Update credentials" }).click();
    await page
      .getByRole("dialog", { name: dialog })
      .getByRole("button", { name: "Save credentials" })
      .waitFor();
  });

export const credentialsForm = (web: Web, dialog: string) =>
  web.read("read the form's fields", async (page) => {
    const form = page.getByRole("dialog", { name: dialog });
    return {
      url: await form.getByRole("textbox", { name: /^Deployment URL/ }).inputValue(),
      key: await form.getByRole("textbox", { name: /^Deploy key/ }).inputValue(),
    };
  });
