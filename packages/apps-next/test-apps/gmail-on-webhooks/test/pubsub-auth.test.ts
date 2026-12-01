import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";
import { verifyPush } from "../pubsub-auth.ts";

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
const audience = "https://gmail.example.com/webhooks/gmail";
const serviceAccount = "gmail-push@ladder.iam.gserviceaccount.com";

const keyPair = () =>
  Effect.promise(() =>
    crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    ),
  );

const sign = (key: CryptoKey, claims: Record<string, unknown>, kid = "key-1") =>
  Effect.promise(async () => {
    const head = Base64Url.encode(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
    const body = Base64Url.encode(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      algorithm,
      key,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `Bearer ${head}.${body}.${Base64Url.encode(new Uint8Array(signature))}`;
  });

const googleKeys = (key: CryptoKey) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.exportKey("jwk", key)),
    (jwk) =>
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            request.url === "https://www.googleapis.com/oauth2/v3/certs"
              ? Response.json({ keys: [{ ...jwk, kid: "key-1" }] })
              : new Response("not found", { status: 404 }),
          ),
        ),
      ),
  );

const claims = (overrides: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: audience,
  exp: Math.floor(Date.now() / 1000) + 600,
  email: serviceAccount,
  email_verified: true,
  ...overrides,
});

it.live("accepts a push Google signed for this address, and refuses anything else", () =>
  Effect.gen(function* () {
    const google = yield* keyPair();
    const other = yield* keyPair();
    const http = yield* googleKeys(google.publicKey);
    const verify = (authorization: string | undefined) =>
      Effect.exit(
        verifyPush(authorization, { audience, serviceAccount }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );

    expect(Exit.isSuccess(yield* verify(yield* sign(google.privateKey, claims())))).toBe(true);
    for (const [why, authorization] of [
      ["no token", undefined],
      ["another key", yield* sign(other.privateKey, claims())],
      ["another issuer", yield* sign(google.privateKey, claims({ iss: "https://evil.example" }))],
      [
        "another address",
        yield* sign(google.privateKey, claims({ aud: "https://elsewhere.example/" })),
      ],
      ["expired", yield* sign(google.privateKey, claims({ exp: 1 }))],
      ["unknown key id", yield* sign(google.privateKey, claims(), "key-2")],
      [
        "another project's service account",
        yield* sign(
          google.privateKey,
          claims({ email: "pusher@another-project.iam.gserviceaccount.com" }),
        ),
      ],
      ["no sender", yield* sign(google.privateKey, claims({ email: undefined }))],
      [
        "a sender Google has not verified",
        yield* sign(google.privateKey, claims({ email_verified: false })),
      ],
    ] as const) {
      expect(Exit.isFailure(yield* verify(authorization)), why).toBe(true);
    }
  }),
);
