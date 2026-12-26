import { PGlite } from "@electric-sql/pglite";
import { PgliteClient } from "@effect/sql-pglite";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { selfHostAuth } from "../src/auth.ts";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";

const origin = "http://localhost:4400";
const settings = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: "a-secret-only-this-test-uses-0123456789",
    },
  }),
);

export const databaseHost = Effect.gen(function* () {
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
  const browser = () => {
    const jar = new Map<string, string>();
    return (path: string, body?: unknown) =>
      Effect.gen(function* () {
        const request = new Request(`${origin}/api/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin,
            "content-type": "application/json",
            cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const answered = yield* auth.handler.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
        );
        const response = HttpServerResponse.toWeb(answered);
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
  return { browser, owner, team, query, invite, register, memberships, inTransaction };
});
