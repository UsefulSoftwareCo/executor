import { expect } from "@effect/vitest";
import { fixedAnswer, startFixedServer, type CliDriver } from "@executor-js/lab";
import { Effect } from "effect";
import { frameworkVersion } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { accountChain, rejected } from "../src/journeys/connect-obo.ts";
import { chooseSubjectAccount, connectIdentity, openConnectForm } from "./support/accounts.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addSource } from "./support/notebook.ts";
import { nameAccount } from "./support/oauth.ts";

const bridgeSource = (base: string) => `import {
  defineApp,
  defineProvider,
  oauth2,
  object,
  ProviderError,
  query,
  router,
} from "apps";

const identity = defineProvider({
  name: "Identity",
  auth: {
    oauth: oauth2({
      grant: "client_credentials",
      tokenUrl: ${JSON.stringify(`${base}/oauth/identity-token`)},
      scopes: ["identity.read"],
      tokenEndpointAuthMethod: "client_secret_post",
    }),
  },
  health: async ({ account }) => {
    if (!String(account.fields.access_token).startsWith("upstream-"))
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const downstream = defineProvider({
  name: "Downstream",
  auth: {
    oauth: oauth2({
      grant: "token_exchange",
      tokenUrl: ${JSON.stringify(`${base}/oauth/exchange`)},
      audience: "https://downstream.example.test",
      scopes: ["downstream.read"],
      tokenEndpointAuthMethod: "client_secret_post",
    }),
  },
  health: async ({ account }) => {
    if (account.fields.access_token !== "exchanged-access-token")
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const ping = query(
  { description: "Call Downstream with the exchanged token", input: object({}) },
  async (ctx) => {
    const response = await fetch(${JSON.stringify(`${base}/downstream`)}, {
      headers: { Authorization: \`Bearer \${ctx.user.accounts.downstream.fields.access_token}\` },
    });
    if (!response.ok) throw new Error(\`Downstream answered \${response.status}\`);
    const body = await response.json();
    return {
      status: body.status,
      exchanged: ctx.user.accounts.downstream.fields.access_token === "exchanged-access-token",
    };
  },
);

export default defineApp(
  { user: { accounts: { identity, downstream } } },
  { tools: router({ ping }) },
);
`;

const addApp = (cli: CliDriver, name: string, source: string) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name,
      deploy: true,
      files: {
        "index.ts": source,
        "package.json": `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });

const identityToken = fixedAnswer(200, {
  access_token: "upstream-secret-token",
  token_type: "Bearer",
  expires_in: 3600,
});

journey(accountChain, ({ cli, local, web }) =>
  Effect.gen(function* () {
    const server = yield* startFixedServer(
      {
        "/oauth/identity-token": identityToken,
        "/oauth/exchange": fixedAnswer(200, {
          access_token: "exchanged-access-token",
          token_type: "Bearer",
          expires_in: 3600,
        }),
        "/downstream": fixedAnswer(200, { status: "ok" }),
      },
      { recordBodies: true },
    );
    yield* addApp(cli, "Bridge", bridgeSource(server.url));
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Bridge", "Accounts");

    yield* web.act("open Downstream before any subject account exists", async (page) => {
      const dialog = await openConnectForm(page, "Downstream");
      await dialog.getByLabel("Client ID").waitFor();
    });
    const emptySubject = yield* web.checkpoint("empty-subject");
    expect(emptySubject).toContain(
      "Connect another OAuth account first to use it as the subject account.",
    );
    expect(emptySubject).toContain(
      "This account’s access token is sent to http://<loopback>/oauth/exchange.",
    );
    expect(emptySubject).not.toContain("Copy redirect URL");

    yield* web.act("close Downstream", async (page) => {
      const dialog = page.getByRole("dialog", { name: "Connect Downstream" });
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* connectIdentity(web);
    yield* nameAccount(web, "Identity primary");

    yield* web.act("connect Downstream on behalf of Identity primary", async (page) => {
      await openConnectForm(page, "Downstream");
      const dialog = await chooseSubjectAccount(page, /Identity primary/u);
      await dialog.getByLabel("Client ID").fill("bridge-client");
      await dialog.getByLabel("Client secret").fill("bridge-secret");
      await dialog.getByRole("button", { name: "Connect Downstream" }).click();
      await page.getByRole("dialog", { name: "Name this account" }).waitFor();
    });
    yield* nameAccount(web, "Downstream exchanged");

    const connected = yield* web.checkpoint("connected");
    expect(connected).toContain("Downstream exchanged");
    expect(connected).toContain("Identity primary");

    const result = yield* cli.run(["call", "tools.bridge.ping"]);
    expect(result.rawStdout).toContain('"exchanged": true');

    yield* web.act("open Downstream again", async (page) => {
      const dialog = await openConnectForm(page, "Downstream");
      await dialog.getByRole("combobox", { name: "Subject account" }).waitFor();
    });
    const savedClient = yield* web.checkpoint("saved-client");
    expect(savedClient).toContain("Subject account");
    expect(savedClient).not.toContain("Client secret");

    yield* web.act("connect Downstream again with the saved client", async (page) => {
      const dialog = await chooseSubjectAccount(page, /Identity primary/u);
      await dialog.getByRole("button", { name: "Connect Downstream" }).click();
      await page.getByRole("dialog", { name: "Name this account" }).waitFor();
    });
    yield* nameAccount(web, "Downstream again");
    const connectedAgain = yield* web.checkpoint("connected-again");
    expect(connectedAgain).toContain("Downstream again");

    const exchanges = yield* server.exchanges;
    const tokenCalls = exchanges.filter((entry) => entry.path === "/oauth/exchange");
    expect(tokenCalls).toHaveLength(2);
    for (const call of tokenCalls)
      expect(call.requestBody).toMatchObject({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "upstream-secret-token",
        subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
        audience: "https://downstream.example.test",
        client_id: "bridge-client",
        client_secret: "bridge-secret",
      });
  }),
);

journey(rejected, ({ cli, local, web }) =>
  Effect.gen(function* () {
    const server = yield* startFixedServer(
      {
        "/oauth/identity-token": identityToken,
        "/oauth/exchange": fixedAnswer(400, {
          error: "invalid_grant",
          error_description: "Subject token rejected by authorization server",
        }),
      },
      { recordBodies: true },
    );
    yield* addApp(cli, "Refused", bridgeSource(server.url));
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Refused", "Accounts");
    yield* connectIdentity(web);
    yield* nameAccount(web, "Identity primary");

    yield* web.act(
      "exchange Identity primary's token at a service that refuses it",
      async (page) => {
        await openConnectForm(page, "Downstream");
        const dialog = await chooseSubjectAccount(page, /Identity primary/u);
        await dialog.getByLabel("Client ID").fill("bridge-client");
        await dialog.getByLabel("Client secret").fill("bridge-secret");
        await dialog.getByRole("button", { name: "Connect Downstream" }).click();
        await dialog.getByRole("alert").waitFor();
      },
    );
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain('alert "Subject token rejected by service"');
    expect(refused).toContain("invalid_grant: Subject token rejected by authorization server");

    yield* web.act("close the refused form", async (page) => {
      const dialog = page.getByRole("dialog", { name: "Connect Downstream" });
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* web.settled;
    const noAccount = yield* web.checkpoint("no-account");
    expect(noAccount).toContain("Identity primary");
    expect(noAccount).toContain("Link an account to use this app.");

    const accounts = yield* web.read("count the saved accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/u })
        .textContent(),
    );
    expect(accounts).toBe("Accounts2");
  }),
);
