import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import {
  actAtStandIn,
  type CliDriver,
  type JourneyStepFailed,
  type StandIn,
} from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { copied } from "./clipboard.ts";
import { createSource } from "./hosted-apps.ts";
import { addSource } from "./notebook.ts";

const signalsIndex = `import { array, defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const service = defineProvider({
  name: "Signal service",
  auth: {
    token: secrets({
      label: "Signal token",
      fields: object({ token: string({ description: "Any token; the service accepts every one" }) }),
    }),
  },
  health: async () => {},
});

const requirements = { user: { accounts: { signals: service } } };

const pushes = {
  account: { user: "signals" },
  config: object({ repository: string({ description: "The repository to watch" }) }),
  state: object({ events: array(string({ description: "An event the repository sends" })) }),
  setup: {
    instructions: "In the repository's settings, add a webhook with the Callback URL and the signing secret.",
    signingSecret: "executor",
  },
  async handle(_ctx, { request }) {
    await request.arrayBuffer();
    return new Response("ok");
  },
};

const status = query({ description: "Say the signals app is running", input: object({}) }, async () => ({ running: true }));

export default defineApp(requirements, async () => ({
  tools: router({ status }),
  webhooks: { pushes },
}));
`;

export const signalsFiles = (version: string) => ({
  "index.ts": signalsIndex,
  "package.json": `${JSON.stringify({ name: "signals", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const addSignals = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, { name: "Signals", files: signalsFiles(version), deploy: true });
  });

export const createSignals = (person: HostedPerson) =>
  createSource(person, { name: "Signals", files: signalsFiles, deploy: true });

export const signalsConfiguration = "Webhook configuration for Signals token";
export const watching = '{"pushes":{"repository":"notes"}}';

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

export const connectSignals = (web: Web, name: string) =>
  web.act(`connect a Signal service account named ${name}`, async (page) => {
    await page.getByRole("button", { name: "Connect new account" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Signal service" });
    await dialog.getByRole("textbox", { name: /^Token/ }).fill("signal-token");
    await dialog.getByRole("button", { name: "Validate" }).click();
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill(name);
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
  });

type Created = Effect.Success<ReturnType<typeof createSignals>>;

export const agentCreatesPushes = (person: HostedPerson, app: Created) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const api = yield* person.host.api(HostedApi);
    const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(person.organization.id);
    const params = { organization, app: app.id };
    const link = (yield* api.appAccounts.userList({ params })).find(
      (entry) => entry.requirement === "signals",
    );
    if (link === undefined) return yield* Effect.die(new Error("Signals has no linked account"));
    return yield* api.webhooks.create({
      params,
      payload: {
        key: "pushes",
        name: "pushes",
        sourceAccount: link.account.id,
        config: { repository: "notes" },
      },
    });
  }).pipe(Effect.orDie);

export const readSetup = (web: Web) =>
  Effect.gen(function* () {
    const callbackUrl = yield* web.read(...copied("Copy callback url"));
    const secret = yield* web.read(...copied("Copy signing secret"));
    return { callbackUrl, secret };
  });

export const addHookAtService = (
  provider: StandIn,
  setup: { readonly callbackUrl: string; readonly secret: string },
) =>
  actAtStandIn(provider, "admin", {
    method: "POST",
    path: "/repos/admin/notes/hooks",
    body: {
      name: "web",
      events: ["push"],
      config: { url: setup.callbackUrl, secret: setup.secret, content_type: "json" },
    },
  });

export const removeHookAtService = (provider: StandIn) =>
  actAtStandIn(provider, "admin", { method: "DELETE", path: "/repos/admin/notes/hooks/1" });

export const openSetup = (web: Web) =>
  web.act("open Complete setup", async (page) => {
    await page.getByRole("link", { name: "Complete setup" }).click();
    await page.getByRole("heading", { level: 1, name: "Set up webhook" }).waitFor();
  });

export const finishSetup = (web: Web) =>
  web.act("enter the setup details, confirm the hook was added and finish setup", async (page) => {
    await page.getByRole("textbox", { name: "Setup details (JSON)" }).fill('{"events":["push"]}');
    await page.getByRole("checkbox", { name: "I added this webhook in the provider." }).check();
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page
      .getByRole("heading", { level: 1, name: /^Webhook (?:ready|disabled)$/u })
      .or(page.getByRole("alert"))
      .first()
      .waitFor();
  });

export const cancelSetup = (web: Web) =>
  web.act("cancel setup", (page) => page.getByRole("button", { name: "Cancel setup" }).click());

export const enterInvalidDetails = (web: Web) =>
  web.act("enter setup details that are not JSON", async (page) => {
    await page.getByRole("textbox", { name: "Setup details (JSON)" }).fill('{"events": [');
    await page.getByRole("checkbox", { name: "I added this webhook in the provider." }).check();
  });

export const seeSubscription = (web: Web) =>
  web.act("see the subscription's state, with the webhook configuration open", async (page) => {
    await page
      .getByText(/^(?:active|setup required|disabled|stopped)$/u)
      .or(page.getByText("No webhook subscriptions"))
      .first()
      .waitFor();
    const collapsed = page
      .locator("details:not([open])")
      .filter({ has: page.getByText(signalsConfiguration, { exact: true }) });
    if ((await collapsed.count()) > 0) await collapsed.locator("summary").click();
    await page.getByRole("textbox", { name: signalsConfiguration }).waitFor();
  });
