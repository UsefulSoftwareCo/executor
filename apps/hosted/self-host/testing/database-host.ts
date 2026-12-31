import { PGlite } from "@electric-sql/pglite";
import { PgliteClient } from "@effect/sql-pglite";
import { Clock, ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  McpAuthentication,
  McpOAuthServer,
  SessionAuthentication,
} from "@executor-js/hosted-server";
import { Principal } from "@executor-js/hosted-server/auth";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { selfHostAuth } from "../src/auth.ts";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";

const settingsAt = (origin: string) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: "a-secret-only-this-test-uses-0123456789",
      },
    }),
  );

export const databaseHostAt = Effect.fnUntraced(function* (origin: string) {
  const settings = settingsAt(origin);
  const pg = yield* Effect.acquireRelease(
    Effect.sync(() => new PGlite()),
    (live) => Effect.promise(() => live.close()),
  );
  const services = yield* Layer.build(
    selfHostDatabaseSchema.pipe(
      Layer.provideMerge(PgliteClient.layer({ liveClient: pg })),
      Layer.provide(settings),
    ),
  );
  const auth = yield* selfHostAuth.pipe(Effect.provide(services), Effect.provide(settings));
  const query = <Row extends object>(statement: string, values: ReadonlyArray<unknown> = []) =>
    Effect.promise(() => pg.query<Row>(statement, [...values])).pipe(
      Effect.map((result) => result.rows),
    );
  const send = (request: Request) =>
    auth.handler.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
      Effect.orDie,
      Effect.map((answered) => HttpServerResponse.toWeb(answered)),
    );
  const signedInAs = (headers: Headers) =>
    Effect.flatMap(SessionAuthentication, ({ current }) => current(headers)).pipe(
      Effect.provide(auth.identity),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request(origin, { headers })),
      ),
      Effect.orDie,
      Effect.map((principal) => principal?.name ?? null),
    );
  const browser = () => {
    const jar = new Map<string, string>();
    return (path: string, body?: unknown, extra: Readonly<Record<string, string>> = {}) =>
      Effect.gen(function* () {
        const request = new Request(`${origin}/api/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin,
            ...(body instanceof URLSearchParams ? {} : { "content-type": "application/json" }),
            cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
            ...extra,
          },
          ...(body === undefined
            ? {}
            : { body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
        });
        const response = yield* send(request);
        for (const cookie of response.headers.getSetCookie()) {
          const [pair = ""] = cookie.split(";");
          const at = pair.indexOf("=");
          jar.set(pair.slice(0, at), pair.slice(at + 1));
        }
        const text = yield* Effect.promise(() => response.text());
        const answer: Record<string, unknown> = text === "" ? {} : JSON.parse(text);
        return { status: response.status, answer };
      });
  };
  const owner = browser();
  yield* owner("/self-host/setup", {
    name: "Owner",
    email: "owner@example.com",
    password: "password-123456",
    organizationName: "Team",
  });
  const [organization] = yield* query<{ id: string }>("select id from organization");
  const team = organization?.id ?? "";
  const invite = (email: string, role: "admin" | "member" = "member") =>
    owner("/organization/invite-member", { email, role, organizationId: team }).pipe(
      Effect.map(({ answer }) => String(answer["id"])),
    );
  const register = (name: string, invitation: string) => {
    const person = browser();
    return person("/self-host/register", {
      name,
      email: `${name}@example.com`,
      password: "password-123456",
      invitation,
    }).pipe(Effect.map(({ status }) => ({ person, status })));
  };
  const memberships = (name: string) =>
    query<{ id: string; role: string }>(
      `select m.id, m.role from member m join "user" u on u.id = m."userId"
        where u.email = $1 order by m."createdAt"`,
      [`${name}@example.com`],
    );
  const inTransaction = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.flatMap(SqlClient.SqlClient, (sql) => sql.withTransaction(effect)).pipe(
      Effect.provide(services),
    );
  const reaches = (token: string) =>
    Effect.gen(function* () {
      const authentication = yield* McpAuthentication;
      return yield* authentication.authenticate(
        new Headers({ authorization: `Bearer ${token}` }),
        {},
      );
    }).pipe(
      Effect.provide(auth.mcpIdentity),
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: () => "works" }),
    );
  const removeAccount = (user: string) =>
    Effect.flatMap(SessionAuthentication, ({ removeUser }) =>
      Effect.flatMap(Schema.decodeUnknownEffect(Principal.fields.userId)(user), removeUser),
    ).pipe(Effect.provide(auth.identity), Effect.orDie);
  const { connections } = yield* McpOAuthServer.pipe(Effect.provide(auth.mcpIdentity));
  const revokeConnections = (user: string) =>
    Effect.gen(function* () {
      const owner = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ userId: Principal.fields.userId, resource: OrganizationId }),
      )({ userId: user, resource: team });
      const agents = yield* connections.agents(owner);
      yield* Effect.forEach(agents, ({ id }) => connections.revokeAgent(owner, id));
      return agents.length;
    }).pipe(Effect.orDie);
  const join = (name: string) =>
    invite(`${name}@example.com`).pipe(
      Effect.flatMap((invitation) => register(name, invitation)),
      Effect.map(({ person }) => person),
    );
  const signInAgain = (email: string) => {
    const elsewhere = browser();
    return elsewhere("/sign-in/email", { email, password: "password-123456" }).pipe(
      Effect.as(elsewhere),
    );
  };
  return {
    origin,
    send,
    signedInAs,
    join,
    signInAgain,
    revokeConnections,
    connections,
    removeAccount,
    browser,
    owner,
    team,
    query,
    invite,
    register,
    memberships,
    inTransaction,
    reaches,
  };
});

export const databaseHost = databaseHostAt("http://localhost:4400");
