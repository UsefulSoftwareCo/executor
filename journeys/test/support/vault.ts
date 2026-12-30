import { Effect } from "effect";
import type { CliDriver, StandIn } from "@executor-js/lab";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

const vaultIndex = (
  base: string,
  webhook: boolean,
  tokenBase: string,
) => `import { decodeJson, defineApp, defineProvider, number, oauth2, ProviderError, query, object, router, string } from "apps";

const user = async (account) => {
  const response = await fetch(${JSON.stringify(`${base}/user`)}, {
    headers: { Authorization: \`Bearer \${account.fields.access_token}\`, Accept: "application/json" },
  });
  if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
  if (!response.ok) throw new Error(\`Vault answered \${response.status}: \${await response.text()}\`);
  return response.json();
};

const vault = defineProvider({
  name: "Vault",
  auth: {
    oauth: oauth2({
      authorizationUrl: ${JSON.stringify(`${base}/login/oauth/authorize`)},
      tokenUrl: ${JSON.stringify(`${tokenBase}/login/oauth/access_token`)},
      scopes: ["read:user"],
      pkce: false,
      tokenEndpointAuthMethod: "client_secret_post",
      clientGuide: "Register an OAuth application in Vault's developer settings.",
    }),
  },
  health: async ({ account }) => {
    await user(account);
  },
});

const whoami = query({ description: "Say who Vault signs you in as", input: object({}) }, async (ctx) => {
  const signedIn = await user(ctx.user.accounts.vault);
  return { login: signedIn.login };
});

${webhook ? webhookSource(base) : ""}
export default defineApp({ user: { accounts: { vault } } }, { tools: router({ whoami${webhook ? ", issues" : ""} })${webhook ? ", webhooks: { issues: issueEvents }" : ""} });
`;

const webhookSource = (base: string) => `
const github = (account, path, init = {}) =>
  fetch(\`${base}\${path}\`, {
    ...init,
    headers: {
      Authorization: \`Bearer \${account.fields.access_token}\`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
  });

const hooks = (config) => \`/repos/admin/\${encodeURIComponent(config.repository)}/hooks\`;

const issueEvents = {
  account: { user: "vault" },
  config: object({ repository: string({ description: "The repository to watch" }) }),
  state: object({ hookId: number() }),
  register: async (_ctx, { config, account, callbackUrl, secret }) => {
    const response = await github(account, hooks(config), {
      method: "POST",
      body: JSON.stringify({ name: "web", active: true, events: ["issues"], config: { url: callbackUrl, content_type: "json", secret } }),
    });
    const hook = await decodeJson(response, object({ id: number() }));
    return { hookId: hook.id };
  },
  unregister: async (_ctx, { config, account, state }) => {
    if (state !== null) await github(account, \`\${hooks(config)}/\${state.hookId}\`, { method: "DELETE" });
  },
  handle: async (ctx, { request, secret }) => {
    const bytes = await request.arrayBuffer();
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const digest = Uint8Array.from(signature.slice(7).match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
    if (!signature.startsWith("sha256=") || !(await crypto.subtle.verify("HMAC", key, digest, bytes)))
      return new Response(null, { status: 401 });
    if (request.headers.get("x-github-event") !== "issues") return new Response(null, { status: 204 });
    const event = JSON.parse(new TextDecoder().decode(bytes));
    ctx.sql.exec("INSERT INTO issues (title) VALUES (?)", event.issue.title);
    return new Response(null, { status: 204 });
  },
};

const issues = query({ description: "List the issues Vault was told about", input: object({}) }, async (ctx) =>
  ctx.sql.exec("SELECT title FROM issues ORDER BY rowid").toArray(),
);
`;

export const vaultFiles = (
  version: string,
  base: string,
  options: { readonly webhook?: boolean; readonly tokenBase?: string } = {},
) => ({
  "index.ts": vaultIndex(base, options.webhook === true, options.tokenBase ?? base),
  ...(options.webhook === true
    ? { "migrations/0001_issues.sql": "CREATE TABLE issues (title TEXT NOT NULL);\n" }
    : {}),
  "package.json": `${JSON.stringify({ name: "vault", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const addVault = (
  cli: CliDriver,
  provider: StandIn,
  options: { readonly webhook?: boolean } = {},
) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Vault",
      deploy: true,
      files: vaultFiles(version, provider.url, options),
    });
  });
