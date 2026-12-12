import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Schema } from "effect";
import {
  mintOAuthClient,
  standInExchanges,
  type JourneyStepFailed,
  type StandIn,
} from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { copied } from "./clipboard.ts";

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

const Organization = Schema.NonEmptyString.pipe(Schema.brand("OrganizationId"));

const exchangesFor = "everyone" as const;
type Requirements = "each-person" | typeof exchangesFor;

const bridgeIndex = (base: string, requirements: Requirements) => {
  const server = `${base}/oauth2/default/v1`;
  const partner = `const partner = defineProvider({
  name: "Partner",
  auth: {
    oauth: oauth2({
      grant: "token_exchange",
      tokenUrl: ${JSON.stringify(`${server}/token`)},
      subjectTokenField: "id_token",
      requestedTokenType: "urn:ietf:params:oauth:token-type:id-jag",
      audience: "https://partner.example.test",
      scopes: ["partner.read"],
      tokenEndpointAuthMethod: "client_secret_post",
    }),
  },
});
`;
  if (requirements === exchangesFor)
    return `import { defineApp, defineProvider, oauth2, object, query, router } from "apps";

${partner}
const status = query({ description: "Say whether Partner is linked", input: object({}) }, async (ctx) => ({
  linked: /^exsec2_[0-9a-f]+_$/u.test(String(ctx.app.accounts.partner.fields.access_token)),
}));

export default defineApp({ app: { accounts: { partner } } }, { tools: router({ status }) });
`;
  return `import { defineApp, defineProvider, oauth2, object, query, router } from "apps";

const okta = defineProvider({
  name: "Okta",
  auth: {
    oauth: oauth2({
      authorizationUrl: ${JSON.stringify(`${server}/authorize`)},
      tokenUrl: ${JSON.stringify(`${server}/token`)},
      scopes: ["openid", "offline_access"],
      tokenEndpointAuthMethod: "client_secret_post",
    }),
  },
});

${partner}
const status = query({ description: "Say whether Partner is linked", input: object({}) }, async (ctx) => ({
  linked: /^exsec2_[0-9a-f]+_$/u.test(String(ctx.user.accounts.partner.fields.access_token)),
}));

export default defineApp({ user: { accounts: { okta, partner } } }, { tools: router({ status }) });
`;
};

export const deployBridge = (
  person: HostedPerson,
  provider: StandIn,
  options: { readonly name: string; readonly requirements: Requirements },
) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const api = yield* person.host.api(HostedApi);
    const organization = yield* Schema.decodeUnknownEffect(Organization)(person.organization.id);
    const release = yield* api.framework.release({ params: { organization } });
    const deployed = yield* api.apps.deploy({
      params: { organization },
      payload: {
        name: options.name,
        files: [
          { path: "index.ts", content: bridgeIndex(provider.url, options.requirements) },
          {
            path: "package.json",
            content: `${JSON.stringify({ name: "bridge", private: true, type: "module", dependencies: { apps: release.version } }, null, 2)}\n`,
          },
        ],
      },
    });
    return { id: deployed.id, name: options.name };
  }).pipe(Effect.orDie);

export const openConnect = (web: Web, service: string) =>
  web.act(`open the form that connects ${service}`, async (page) => {
    await page
      .getByRole("region", { name: service })
      .getByRole("button", { name: "Connect new account" })
      .click();
    await page
      .getByRole("dialog", { name: `Connect ${service}` })
      .getByRole("group", { name: "Connection options" })
      .waitFor();
  });

const dialog = (page: Page, service: string) =>
  page.getByRole("dialog", { name: `Connect ${service}` });

export const enterMintedClient = (web: Web, provider: StandIn, service: string) =>
  Effect.gen(function* () {
    const redirect =
      service === "Okta"
        ? yield* web.read(...copied("Copy redirect URL"))
        : "http://127.0.0.1:9/callback";
    const client = yield* mintOAuthClient(provider, redirect).pipe(Effect.orDie);
    yield* web.act(`enter a client's details for ${service}`, async (page) => {
      await dialog(page, service)
        .getByLabel("Client ID")
        .fill(client.client_id ?? "");
      await dialog(page, service)
        .getByLabel("Client secret")
        .fill(client.client_secret ?? "");
    });
  });

export const signInAtOkta = (web: Web) =>
  web.act("sign in at Okta as its test user", async (page) => {
    await dialog(page, "Okta").getByRole("button", { name: "Connect Okta" }).click();
    await page.getByRole("button", { name: /testuser@okta\.local/u }).click();
    await page.getByRole("dialog", { name: "Name this account" }).waitFor();
  });

export const chooseSubjectAccount = (web: Web, account: RegExp) =>
  web.act("choose the account to act on behalf of", async (page) => {
    await dialog(page, "Partner").getByRole("combobox", { name: "Subject account" }).click();
    await page.getByRole("option", { name: account }).click();
  });

export const enterAnotherClient = (web: Web) =>
  web.act("choose to enter another client's details", async (page) => {
    const form = dialog(page, "Partner");
    await form.locator("details").filter({ hasText: "Advanced" }).locator("summary").click();
    await form.getByRole("combobox", { name: "OAuth client" }).click();
    await page.getByRole("option", { name: "New client credentials" }).click();
    await form.getByLabel("Client ID").waitFor();
  });

export const tokenExchanges = (provider: StandIn) =>
  standInExchanges(provider).pipe(
    Effect.map((exchanges) =>
      exchanges.flatMap((exchange) =>
        "request" in exchange && exchange.request.operation === "okta.oauth.tokenExchange"
          ? [exchange.status]
          : [],
      ),
    ),
  );
