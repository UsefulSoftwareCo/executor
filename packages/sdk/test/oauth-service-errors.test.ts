import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { maxOAuthServiceTextLength } from "../src/contracts/oauth.ts";
import { makeOAuthProtocol } from "../src/implementation/oauth-protocol.ts";
import declarations from "./oauth-service-errors.verifies.ts";

const service = "https://sign-in.example";

const refusedRenewal = (description: string) =>
  makeOAuthProtocol({
    httpClient: HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            { error: "invalid_grant", error_description: description },
            { status: 400 },
          ),
        ),
      ),
    ),
    clientName: "Executor",
    urlPolicy: { allowLoopbackHttp: false, allowedHttpOrigins: [] },
  })
    .refresh({
      server: {
        issuer: service,
        authorization_endpoint: `${service}/authorize`,
        token_endpoint: `${service}/token`,
      },
      client: { client_id: "client", token_endpoint_auth_method: "none" },
      clientKind: { kind: "stored" },
      refreshToken: "renewal",
    })
    .pipe(
      Effect.flip,
      Effect.map((failure) => failure.serviceError),
    );

const refusal = (description: string) => ({ error: "invalid_grant", description });
const part = (length: number) => "Zq7-Zq_".repeat(Math.ceil(length / 7)).slice(0, length);
const Length = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 900 }));

tests(declarations, {
  "signed-tokens-replaced": property(
    {
      words: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxOAuthServiceTextLength })),
      header: Length,
      claims: Length,
      signature: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 })),
    },
    ({ words, header, claims, signature }) =>
      Effect.gen(function* () {
        const token = `eyJ${part(header)}.${part(claims)}.${part(signature)}`;
        const said = yield* refusedRenewal(`${"w".repeat(words)} (${token}) is spent`);
        const whole = `${"w".repeat(words)} ([redacted]) is spent`.trim();
        expect(said).toEqual(
          refusal(
            whole.length <= maxOAuthServiceTextLength
              ? whole
              : `${whole.slice(0, maxOAuthServiceTextLength - 1)}…`,
          ),
        );

        const lookalikes = `eyJ. eyJ${part(9)}.${part(9)} xeyJa.b.c eyJa..b`;
        expect(yield* refusedRenewal(lookalikes)).toEqual(refusal(lookalikes));
        expect(yield* refusedRenewal(`a.b-${token}.next ${token}.`)).toEqual(
          refusal("a.b-[redacted].next [redacted]."),
        );
      }),
  ),
});
