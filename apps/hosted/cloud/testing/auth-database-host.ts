import {
  deleteUserRecords,
  makeOrganizationRemovals,
  mcpAccessRefusal,
  McpAuthentication,
  mcpConnectionStore,
  provisionHostedOAuthResources,
} from "@executor-js/hosted-server";
import { Principal } from "@executor-js/hosted-server/auth";
import { migrateHostedSchemas } from "@executor-js/hosted-server/migrations";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { emptyDatabase } from "@executor-js/lab";
import { makeAuthDatabase } from "@executor-js/mcp-auth/node-database";
import type { ConnectionId, ConnectionPolicy } from "@executor-js/mcp-auth/connections";
import { betterAuth } from "better-auth";
import { Clock, ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { authAudit } from "../src/implementation/auth-audit.ts";
import type { Audit, Send, SignInHost } from "../../server/testing/approved-client.ts";
import { cloudAuthOptions, cloudAuthSettings } from "../src/implementation/auth-options.ts";
import { mcpAuthentication } from "../src/infrastructure/mcp-auth.ts";

const origin = "http://localhost:4411";
const settings = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BETTER_AUTH_URL: origin,
      GOOGLE_CLIENT_ID: "google",
      GOOGLE_CLIENT_SECRET: "google-secret",
      GITHUB_CLIENT_ID: "github",
      GITHUB_CLIENT_SECRET: "github-secret",
    },
  }),
);

export const authDatabaseHost = Effect.gen(function* () {
  const services = yield* Layer.build(emptyDatabase());
  const db = yield* makeAuthDatabase.pipe(Effect.provide(services));
  const configured = yield* cloudAuthSettings.pipe(Effect.provide(settings));
  const codes = new Map<string, string>();
  const base = cloudAuthOptions(
    { ...configured, rateLimitEnabled: true },
    ["cf-connecting-ip"],
    ({ to, text }) =>
      Effect.sync(() => {
        const code = /\b\d{6}\b/u.exec(Redacted.value(text))?.[0];
        if (code !== undefined) codes.set(to, code);
      }),
    {
      removed: (organization) =>
        Schema.decodeUnknownEffect(OrganizationId)(organization).pipe(
          Effect.flatMap((id) =>
            makeOrganizationRemovals(
              Effect.service(SqlClient.SqlClient).pipe(Effect.provide(services)),
            ).tombstones(id),
          ),
          Effect.runPromise,
        ),
    },
  );
  const background: Array<Promise<unknown>> = [];
  const audits: Array<Audit> = [];
  const options = {
    ...base,
    plugins: [
      ...base.plugins,
      authAudit(async ({ action, outcome, target }, session) => {
        audits.push({ action: `${action} ${outcome}`, target: target?.id, by: session?.user });
      }),
    ],
    database: { db, type: "postgres" as const, transaction: true as const },
    secret: "a-secret-only-this-test-uses-0123456789",
    advanced: {
      ...base.advanced,
      backgroundTasks: { handler: (task: Promise<unknown>) => void background.push(task) },
    },
  };
  yield* migrateHostedSchemas(options).pipe(Effect.provide(services));
  const auth = betterAuth(options);
  const context = yield* Effect.promise(() => auth.$context);
  const origins = {
    origin: configured.url,
    resourceOrigins: configured.resourceOrigins,
    issuer: configured.issuer,
  };
  yield* provisionHostedOAuthResources(origins, context);
  const identity = mcpAuthentication(
    origins,
    () => Effect.die("No browser grant is read here"),
    Effect.provide(services),
  );
  const query: SignInHost["query"] = <Row extends object>(
    statement: string,
    values: ReadonlyArray<unknown> = [],
  ) =>
    Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe<Row>(statement, [...values])).pipe(
      Effect.provide(services),
      Effect.orDie,
    );
  const browser = (): Send => {
    const jar = new Map<string, string>();
    return (path, body, extra = {}) =>
      Effect.promise(async () => {
        const form = body instanceof URLSearchParams;
        const response = await auth.handler(
          new Request(`${origin}/api/auth${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: {
              origin,
              "cf-connecting-ip": "192.0.2.1",
              ...(form ? {} : { "content-type": "application/json" }),
              cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
              ...extra,
            },
            ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
          }),
        );
        for (const cookie of response.headers.getSetCookie()) {
          const [pair = ""] = cookie.split(";");
          const at = pair.indexOf("=");
          jar.set(pair.slice(0, at), pair.slice(at + 1));
        }
        const text = await response.text();
        await Promise.all(background.splice(0));
        const answer: Record<string, unknown> = text === "" ? {} : JSON.parse(text);
        return { status: response.status, answer };
      });
  };
  const signInAgain = (email: string) =>
    Effect.gen(function* () {
      const person = browser();
      yield* person("/email-otp/send-verification-otp", { email, type: "sign-in" });
      yield* person("/sign-in/email-otp", { email, otp: codes.get(email) });
      return person;
    });
  const owner = yield* signInAgain("owner@example.com");
  const { answer: created } = yield* owner("/organization/create", {
    name: "Team",
    slug: "team",
    keepCurrentActiveOrganization: true,
  });
  const team = String(created["id"]);
  const join = (name: string) =>
    Effect.gen(function* () {
      const email = `${name}@example.com`;
      const { answer: invitation } = yield* owner("/organization/invite-member", {
        email,
        role: "member",
        organizationId: team,
      });
      const person = yield* signInAgain(email);
      yield* person("/organization/accept-invitation", { invitationId: invitation["id"] });
      return person;
    });
  const accessOf = (token: string) =>
    Effect.flatMap(McpAuthentication, ({ authenticate }) =>
      authenticate(new Headers({ authorization: `Bearer ${token}` }), {}),
    ).pipe(
      Effect.provide(identity),
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
    );
  const refusalOf = (token: string) =>
    accessOf(token).pipe(
      Effect.map((access) => mcpAccessRefusal(access, { mode: "model" })?.reason),
      Effect.orDie,
    );
  const addressOf = (token: string, connection?: ConnectionId) =>
    Effect.gen(function* () {
      const { authenticate } = yield* McpAuthentication;
      yield* authenticate(new Headers({ authorization: `Bearer ${token}` }), { connection });
      return (yield* Effect.currentSpan).attributes.get("executor.mcp.address");
    }).pipe(
      Effect.withSpan("request", { kind: "server" }),
      Effect.provide(identity),
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      Effect.orDie,
    );
  const reaches = (token: string) =>
    accessOf(token).pipe(Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: () => "works" }));
  const userId = (user: string) => Schema.decodeUnknownEffect(Principal.fields.userId)(user);
  const removeAccount = (user: string) =>
    userId(user).pipe(
      Effect.flatMap((id) => deleteUserRecords(context.adapter, id)),
      Effect.orDie,
    );
  const connections = mcpConnectionStore((run) =>
    Effect.tryPromise({ try: () => run(auth.api), catch: (cause) => cause }),
  );
  const saveConnection = (user: string, id: ConnectionId, policy: ConnectionPolicy) =>
    Effect.gen(function* () {
      const connectionOwner = {
        userId: yield* userId(user),
        resource: yield* Schema.decodeUnknownEffect(OrganizationId)(team),
      };
      return yield* connections.create(connectionOwner, { id, name: "Connection", policy });
    }).pipe(Effect.orDie);
  const revokeConnections = (user: string) =>
    Effect.gen(function* () {
      const connectionOwner = {
        userId: yield* userId(user),
        resource: yield* Schema.decodeUnknownEffect(OrganizationId)(team),
      };
      const agents = yield* connections.agents(connectionOwner);
      yield* Effect.forEach(agents, ({ id }) => connections.revokeAgent(connectionOwner, id));
      return agents.length;
    }).pipe(Effect.orDie);
  return {
    origin,
    team,
    owner,
    browser,
    query,
    join,
    signInAgain,
    reaches,
    removeAccount,
    revokeConnections,
    refusalOf,
    addressOf,
    saveConnection,
    connections,
    audits,
  } satisfies SignInHost & Record<"refusalOf" | "addressOf" | "saveConnection", unknown>;
});
