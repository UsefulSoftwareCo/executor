import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HostedVisitor } from "../../src/implementation/harness.ts";

export const signInRequest = (person: HostedVisitor) => {
  const dashboard = new URL(person.url).origin;
  return (url: URL) => url.origin === dashboard && url.pathname === "/app-auth";
};

export const dashboardSession = (person: HostedVisitor) => ({
  label: "the person's dashboard session",
  value: Redacted.make(person.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")),
  scheme: "cookie" as const,
});

const Grants = Schema.Array(
  Schema.Struct({ clientId: Schema.String, grant: Schema.Struct({ id: Schema.String }) }),
);

export const grantOf = (person: HostedVisitor, clientId: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const listed = yield* client.execute(
      HttpClientRequest.get(`${person.url}/api/auth/mcp/grants`).pipe(
        HttpClientRequest.setHeaders({
          cookie: Redacted.value(dashboardSession(person).value),
          origin: new URL(person.url).origin,
        }),
      ),
    );
    const text = yield* listed.text;
    if (listed.status !== 200)
      return yield* Effect.die(new Error(`listing grants answered ${listed.status}: ${text}`));
    const grant = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Grants))(text)).find(
      (entry) => entry.clientId === clientId,
    );
    if (grant === undefined)
      return yield* Effect.die(new Error("the person has no grant for the journey's client"));
    return grant.grant.id;
  }).pipe(Effect.orDie);
