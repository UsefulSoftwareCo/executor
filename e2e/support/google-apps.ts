import { checkSource } from "./check-source.ts";
import { expect } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { request as httpRequest } from "node:http";
import { Api, body, type Session } from "./api.ts";
import { Browser } from "./browser.ts";
import { selfHostAppsHostSetup } from "./self-host-apps.ts";
import { Target } from "./platform.ts";
import { McpClient } from "./mcp-client.ts";
import { Evidence } from "./evidence.ts";
import { pairLocalOperator } from "./mcp-consent.ts";
import { readAppDirectory, type AppSourceFile } from "./app-source.ts";
import { dnsAnswers, tlsAnswers } from "./address-probe.ts";
import type { GoogleEmulator } from "./google-emulator.ts";

export const testApps = "packages/apps-next/test-apps";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const AppRef = Schema.Struct({ id: Schema.String, slug: Schema.String });
const DeployCall = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Union([Deployed, AppRef]),
});
const Executed = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
});
export const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
    toolCalls: Schema.Array(Schema.Struct({ name: Schema.String, outcome: Schema.String })),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const OAuthClient = Schema.Struct({ id: Schema.String });
const SavedClient = Schema.Struct({ client: OAuthClient });
const Connection = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Completed = Schema.Struct({ id: Schema.String });

const atTheEmulator = (
  real: string,
  emulator: GoogleEmulator,
  profile: string,
  map: Readonly<Record<string, string>>,
) => `Provider.make({
  name: ${real}.description.name,
  auth: { oauth: { ...${real}.description.auth["oauth"]!, discover: ${JSON.stringify(emulator.base)} } },
  hosts: [${JSON.stringify(emulator.host)}],
  check: ${checkSource(`${emulator.base}${profile}`, map)},
})`;

export const googleSource = (emulator: GoogleEmulator) => `import { Provider } from "apps";
import { Effect } from "effect";
import { Gmail as RealGmail, GoogleCalendar as RealCalendar } from "apps/providers/google";

export const Gmail = ${atTheEmulator("RealGmail", emulator, "/gmail/v1/users/me/profile", { externalId: "emailAddress", email: "emailAddress" })};

export const GoogleCalendar = ${atTheEmulator("RealCalendar", emulator, "/calendar/v3/users/me/calendarList/primary", { externalId: "id", email: "id" })};

export const gmailApi = ${JSON.stringify(emulator.gmailApi)};
export const calendarApi = ${JSON.stringify(`${emulator.base}/calendar/v3`)};

export const pushIssuers = [${JSON.stringify(emulator.base)}];
export const pushCerts = ${JSON.stringify(`${emulator.base}/oauth2/v3/certs`)};
`;

export const appFiles = (directory: string, emulator: GoogleEmulator) =>
  Effect.map(readAppDirectory(`${testApps}/${directory}`), (files) =>
    files.map((file): AppSourceFile =>
      file.path === "google.ts" ? { ...file, content: googleSource(emulator) } : file,
    ),
  );

type Reply_ = Effect.Success<ReturnType<Session["send"]>>;
type Send = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  payload?: unknown,
) => Effect.Effect<Reply_, unknown>;

const agentOver = (
  client: Effect.Success<ReturnType<McpClient["Service"]["connect"]>>,
  evidence: Evidence["Service"],
  deployCall: (payload: Record<string, unknown>) => {
    readonly path: string;
    readonly input: Record<string, unknown>;
  },
) => {
  const prompts: Array<{ readonly step: string; readonly prompt: unknown }> = [];
  const run = (step: string, name: string, input: Record<string, unknown>) =>
    client.use(step, (connection, signal) =>
      connection.callTool({ name, arguments: input }, undefined, { signal }),
    );
  const tool = (step: string, name: "call" | "execute", input: Record<string, unknown>) =>
    Effect.gen(function* () {
      let result = yield* run(step, name, input);
      for (let round = 0; round < 5; round++) {
        const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
        if (pending._tag === "None") break;
        prompts.push({ step, prompt: result.structuredContent });
        result = yield* run(`${step}: the person approves`, "resume", {
          requestId: pending.value.requestId,
          response: { action: "accept", content: {} },
        });
      }
      yield* evidence.json(
        `${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
        result.structuredContent ?? result,
      );
      if (result.structuredContent === undefined) {
        return yield* Effect.die(
          `${step} answered with no structured content: ${JSON.stringify(result).slice(0, 2_000)}`,
        );
      }
      return result.structuredContent;
    });
  const approvals = Effect.sync(() => [...prompts]);
  const deploy = (step: string, payload: Record<string, unknown>) =>
    tool(step, "call", { calls: deployCall(payload) }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Executed)),
      Effect.flatMap(({ execution }) => Schema.decodeUnknownEffect(DeployCall)(execution.value)),
      Effect.map(({ value }) => ("app" in value ? value.app : value)),
    );
  const call = (step: string, slug: string, name: string, input: unknown) =>
    tool(step, "call", {
      calls: { path: `tools[${JSON.stringify(slug)}].${name}`, input },
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Called)));
  const succeeded =
    <A>(schema: Schema.Codec<A>) =>
    (step: string, slug: string, name: string, input: unknown) =>
      Effect.gen(function* () {
        const { execution } = yield* call(step, slug, name, input);
        expect(
          execution.toolCalls.map((entry) => entry.outcome),
          `${step}: ${JSON.stringify(execution.value)}`,
        ).toEqual(["success"]);
        return yield* Schema.decodeUnknownEffect(schema)(execution.value.value);
      });
  return { tool, deploy, deployCall, call, succeeded, approvals };
};

export const agentAndPerson = (label: string) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const send: Send = (method, path, payload) => session.send(method, path, payload, headers);
    const client = yield* mcp.connect(target.apiKey, label);
    yield* recordWhoami(evidence, target.metadata.origin, "/mcp/whoami", headers);
    const agent = agentOver(client, evidence, (payload) => ({
      path: "tools.executor.apps.deploy",
      input: { body: { owner: "local", ...payload } },
    }));
    return { target, evidence, send, ...agent };
  });

export type Agent = Effect.Success<ReturnType<typeof agentAndPerson>>;

export const registerOAuthClient = (agent: Agent, emulator: GoogleEmulator) =>
  Effect.gen(function* () {
    const registered = yield* agent.send("POST", "/v1/oauth-clients", {
      owner: "local",
      issuer: emulator.base,
      clientId: emulator.client.clientId,
      clientSecret: Redacted.value(emulator.client.clientSecret),
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const client = (yield* body(OAuthClient, registered)).id;
    yield* Effect.addFinalizer(() =>
      agent.send("DELETE", `/v1/oauth-clients/${client}?owner=local`).pipe(Effect.orDie),
    );
    return client;
  });

export const linkGoogle = (
  agent: Agent,
  emulator: GoogleEmulator,
  input: {
    readonly app: string;
    readonly oauthClient: string;
    readonly email: string;
    readonly requirement: string;
    readonly scope: "user" | "app";
    readonly label: string;
  },
) =>
  Effect.gen(function* () {
    const connection = yield* body(
      Connection,
      yield* agent.send("POST", "/v1/account-connections", {
        owner: "local",
        target: { app: input.app, requirement: input.requirement, scope: input.scope },
      }),
    );
    const startedResponse = yield* agent.send("POST", "/v1/account-connections/oauth/start", {
      connection: connection.id,
      owner: "local",
      method: "oauth",
      label: input.label,
      redirectUri: `${agent.target.metadata.origin}/api/oauth/callback`,
      client: { id: input.oauthClient },
    });
    expect(startedResponse.status, JSON.stringify(startedResponse.body)).toBe(200);
    const started = yield* body(Started, startedResponse);
    const completed = yield* agent.send("POST", "/v1/account-connections/oauth/complete", {
      connection: connection.id,
      owner: "local",
      callbackUrl: yield* emulator.consent(started.authorizationUrl, input.email),
    });
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    return (yield* body(Completed, completed)).id;
  });

export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
}

export const fromOutside = (
  origin: string,
  app: string,
  path: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  } = {},
) =>
  Effect.callback<Reply, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: {
          ...init.headers,
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    if (init.body !== undefined) sent.write(init.body);
    sent.end();
  }).pipe(Effect.orDie);

export interface App {
  readonly id: string;
  readonly slug: string;
}

export interface LinkInput {
  readonly app: string;
  readonly oauthClient: string;
  readonly email: string;
  readonly requirement: string;
  readonly scope: "user" | "app";
  readonly label: string;
}

type Outside = NonNullable<Parameters<typeof fromOutside>[3]>;

const outsideAt = (origin: string, host: string, path: string, init: Outside = {}) =>
  Effect.callback<Reply, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: { ...init.headers, host },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    if (init.body !== undefined) sent.write(init.body);
    sent.end();
  }).pipe(Effect.orDie);

export const localAppsHost = (label: string) =>
  Effect.gen(function* () {
    const agent = yield* agentAndPerson(label);
    const browser = yield* Browser;
    const origin = agent.target.metadata.origin;
    const port = new URL(origin).port;
    const appHostname = (app: App) => `${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;
    return {
      ...agent,
      name: "local" as const,
      origin,
      apiKey: agent.target.apiKey,
      person: pairLocalOperator,
      organization: undefined as string | undefined,
      whoami: (token: Redacted.Redacted<string>, path: string) =>
        Effect.map(
          outsideAt(origin, new URL(origin).host, path, {
            headers: { authorization: `Bearer ${Redacted.value(token)}` },
          }),
          (answer) => ({ status: answer.status, body: answer.text }),
        ),
      appApi: (app: App) => `/api/apps/${app.id}`,
      removeApp: (app: App) => Effect.asVoid(agent.send("DELETE", `/v1/apps/${app.id}`)),
      saveOAuthClient: (emulator: GoogleEmulator) => registerOAuthClient(agent, emulator),
      link: (emulator: GoogleEmulator, input: LinkInput) => linkGoogle(agent, emulator, input),
      oauthCallback: Effect.succeed(`${origin}/api/oauth/callback`),
      learnOrigin: (_app: App, _url: string) => Effect.void,
      addressReady: (_app: App) => Effect.void,
      appOrigin: (app: App) => Effect.succeed(`http://${appHostname(app)}`),
      outside: (app: App, path: string, init?: Outside) =>
        outsideAt(origin, appHostname(app), path, init),
      signInBrowser: Effect.gen(function* () {
        const pairing = yield* agent.send("POST", "/auth/pair");
        const pairUrl = (pairing.body as { readonly url: string }).url;
        yield* browser.use("Pair the browser", (page) => page.goto(pairUrl));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
      }),
    };
  });

const recordWhoami = (
  evidence: Evidence["Service"],
  origin: string,
  path: string,
  headers: Record<string, string>,
) =>
  Effect.gen(function* () {
    const answer = yield* outsideAt(origin, new URL(origin).host, path, { headers });
    yield* evidence.json(`mcp-whoami-${path.includes("?") ? "model" : "plain"}.json`, {
      url: `${origin}${path}`,
      status: answer.status,
      body: answer.text,
    });
  });

const HostFacts = Schema.Struct({
  address: Schema.Struct({ url: Schema.String, status: Schema.String }),
});

const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });

const outsideOver = (http: HttpClient.HttpClient, url: string, init: Outside = {}) =>
  http
    .execute(
      HttpClientRequest.make((init.method ?? "GET") as "GET")(url).pipe(
        HttpClientRequest.setHeaders(init.headers ?? {}),
        init.body === undefined
          ? (request) => request
          : HttpClientRequest.bodyText(init.body, init.headers?.["content-type"] ?? "text/plain"),
      ),
    )
    .pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (text): Reply => ({
          status: response.status,
          headers: response.headers,
          text,
        })),
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.scoped,
      Effect.orDie,
    );

const ApiKey = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

const hostedAppsHost = (label: string, kind: "self-host" | "cloud") =>
  Effect.gen(function* () {
    const setup = yield* selfHostAppsHostSetup;
    const { api, actors, prefix } = setup;
    const organisationReady = Date.now();
    const target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence,
      browser = yield* Browser;
    const person = actors.owner;
    const origin = target.metadata.origin;
    const send: Send = (method, path, payload) => api.request(person, method, path, payload);
    const issued = yield* api.request(person, "POST", "/api/auth/api-key/create", {
      name: `Google test apps ${label}`,
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    const key = yield* body(ApiKey, issued);
    yield* Effect.addFinalizer(() =>
      Effect.ignore(api.request(person, "POST", "/api/auth/api-key/delete", { keyId: key.id })),
    );
    const client = yield* mcp.connect(key.key, label, {
      organization: actors.organization.id,
      mode: "model",
    });
    const whoamiHeaders = {
      authorization: `Bearer ${Redacted.value(key.key)}`,
      "x-executor-organization": actors.organization.id,
    };
    for (const [file, path] of [
      ["mcp-whoami-plain.json", "/mcp/whoami"],
      ["mcp-whoami-model.json", "/mcp/whoami?elicitation_mode=model"],
    ] as const) {
      const answer = yield* outsideOver(yield* HttpClient.HttpClient, `${origin}${path}`, {
        headers: whoamiHeaders,
      });
      yield* evidence.json(file, {
        url: `${origin}${path}`,
        status: answer.status,
        body: answer.text,
      });
    }
    const agent = agentOver(client, evidence, ({ app, ...payload }) =>
      typeof app === "string"
        ? { path: "tools.executor.appManagement.deploy", input: { path: { app }, body: payload } }
        : { path: "tools.executor.apps.deploy", input: { body: payload } },
    );
    const appHostname = (app: App) =>
      `${app.slug}.${actors.organization.slug}.localhost:${new URL(origin).port}`;
    const http = yield* HttpClient.HttpClient;
    const learned = new Map<string, string>();
    const cloudOrigin = (app: App) =>
      kind !== "cloud"
        ? Effect.succeed(`http://${appHostname(app)}`)
        : learned.has(app.id)
          ? Effect.succeed(learned.get(app.id)!)
          : Effect.gen(function* () {
              const located = yield* send("GET", `${prefix}/apps/${app.id}/ui`);
              const url = (located.body as { readonly url?: string | null } | null)?.url;
              if (typeof url !== "string") {
                return yield* Effect.die(
                  `The app ${app.slug} has no address Executor reports and none was learned from it: ${JSON.stringify(located.body)}`,
                );
              }
              learned.set(app.id, new URL(url).origin);
              return new URL(url).origin;
            });
    return {
      ...agent,
      name: kind,
      target,
      evidence,
      send,
      origin,
      apiKey: key.key,
      person: Effect.succeed(person),
      organization: actors.organization.id as string | undefined,
      whoami: (token: Redacted.Redacted<string>, path: string) =>
        Effect.map(
          outsideOver(http, `${origin}${path}`, {
            headers: {
              authorization: `Bearer ${Redacted.value(token)}`,
              "x-executor-organization": actors.organization.id,
            },
          }),
          (answer) => ({ status: answer.status, body: answer.text }),
        ),
      appApi: (app: App) => `${prefix}/apps/${app.id}`,
      removeApp: (app: App) => Effect.asVoid(send("DELETE", `${prefix}/apps/${app.id}`)),
      saveOAuthClient: (emulator: GoogleEmulator) =>
        Effect.gen(function* () {
          const saved = yield* send("POST", `${prefix}/oauth-clients`, {
            issuer: emulator.base,
            clientId: emulator.client.clientId,
            clientSecret: Redacted.value(emulator.client.clientSecret),
          });
          expect(saved.status, JSON.stringify(saved.body)).toBe(200);
          const id = (yield* body(SavedClient, saved)).client.id;
          yield* Effect.addFinalizer(() =>
            Effect.ignore(send("DELETE", `${prefix}/oauth-clients/${id}`)),
          );
          return id;
        }),
      link: (emulator: GoogleEmulator, input: LinkInput) =>
        Effect.gen(function* () {
          const { connection } = yield* setup.startConnection(person, input.app, input.requirement);
          const startedResponse = yield* send(
            "POST",
            `${prefix}/connections/${connection}/oauth/start`,
            {
              method: "oauth",
              label: input.label,
              client: { id: input.oauthClient },
            },
          );
          expect(startedResponse.status, JSON.stringify(startedResponse.body)).toBe(200);
          const started = yield* body(Started, startedResponse);
          const completed = yield* send(
            "POST",
            `${prefix}/connections/${connection}/oauth/complete`,
            {
              callbackUrl: yield* emulator.consent(started.authorizationUrl, input.email),
            },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);
          return (yield* body(Completed, completed)).id;
        }),
      addressReady: (app: App) =>
        Effect.gen(function* () {
          if (kind !== "cloud") return;
          const started = Date.now();
          const statuses: Array<{ readonly seconds: number; readonly status: string }> = [];
          let found: { readonly url: string; readonly status: string } | null = null;
          const look = Effect.gen(function* () {
            const response = yield* send("GET", `${prefix}/apps/${app.id}/host`);
            const facts = Schema.decodeUnknownOption(HostFacts)(response.body);
            const status =
              facts._tag === "Some" ? facts.value.address.status : `answered ${response.status}`;
            if (facts._tag === "Some") found = facts.value.address;
            if (statuses.at(-1)?.status !== status)
              statuses.push({ seconds: (Date.now() - started) / 1000, status });
            if (status !== "ready") return yield* Effect.fail("not yet" as const);
          });
          const outcome = yield* look.pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 150 }),
            Effect.option,
          );
          const hostname = found === null ? null : new URL((found as { url: string }).url).hostname;
          const readings =
            outcome._tag === "Some" || hostname === null
              ? null
              : { dns: yield* dnsAnswers(hostname), tls: yield* tlsAnswers(hostname) };
          yield* evidence.json(`address-readiness-${app.slug}.json`, {
            address: found,
            statuses,
            readyAfterSeconds: outcome._tag === "Some" ? (Date.now() - started) / 1000 : null,
            readings,
          });
          expect(outcome._tag, JSON.stringify(statuses)).toBe("Some");
        }),
      learnOrigin: (app: App, url: string) =>
        Effect.gen(function* () {
          const appOrigin = new URL(url).origin;
          learned.set(app.id, appOrigin);
          if (kind !== "cloud") return;
          const started = Date.now();
          const attempts: Array<{
            readonly at: string;
            readonly seconds: number;
            readonly status: number | null;
            readonly error: string | null;
          }> = [];
          const attempt = (status: number | null, error: string | null) =>
            Effect.sync(() => {
              attempts.push({
                at: new Date().toISOString(),
                seconds: (Date.now() - started) / 1000,
                status,
                error,
              });
            });
          yield* http.get(`${appOrigin}/`).pipe(
            Effect.flatMap((response) => attempt(response.status, null)),
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            Effect.scoped,
            Effect.timeout("10 seconds"),
            Effect.tapError((error) => attempt(null, String(error))),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 120 }),
            Effect.ignore,
            Effect.ensuring(
              Effect.suspend(() =>
                evidence.json(`app-address-answered-${app.slug}.json`, {
                  origin: appOrigin,
                  organisationReadyAt: new Date(organisationReady).toISOString(),
                  learnedAt: new Date(started).toISOString(),
                  organisationAgeAtFirstProbe: (started - organisationReady) / 1000,
                  firstAnsweredAfterOrganisation:
                    attempts.find((entry) => entry.status !== null) === undefined
                      ? null
                      : (started - organisationReady) / 1000 +
                        attempts.find((entry) => entry.status !== null)!.seconds,
                  attempts,
                }),
              ),
            ),
          );
        }),
      appOrigin: (app: App) => cloudOrigin(app),
      outside: (app: App, path: string, init?: Outside) =>
        kind === "cloud"
          ? Effect.flatMap(cloudOrigin(app), (appOrigin) =>
              outsideOver(http, `${appOrigin}${path}`, init),
            )
          : outsideAt(origin, appHostname(app), path, init),
      oauthCallback: Effect.map(
        Effect.flatMap(send("GET", `${prefix}/inventory`), (response) => body(Inventory, response)),
        (inventory) => inventory.accountSetup.redirectUri,
      ),
      signInBrowser: browser.login(person),
    };
  });

export const selfHostAppsHost = (label: string) => hostedAppsHost(label, "self-host");

export const cloudAppsHost = (label: string) => hostedAppsHost(label, "cloud");

export type AppsHost =
  | Effect.Success<ReturnType<typeof localAppsHost>>
  | Effect.Success<ReturnType<typeof selfHostAppsHost>>;
