import { Effect } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
const certs = "https://www.googleapis.com/oauth2/v3/certs";

export const googleSigner = Effect.gen(function* () {
  const keys = yield* Effect.promise(() =>
    crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    ),
  );
  const jwk = yield* Effect.promise(() => crypto.subtle.exportKey("jwk", keys.publicKey));
  const sign = (claims: Record<string, unknown>) =>
    Effect.promise(async () => {
      const head = Base64Url.encode(JSON.stringify({ alg: "RS256", kid: "google-1", typ: "JWT" }));
      const body = Base64Url.encode(JSON.stringify(claims));
      const signature = await crypto.subtle.sign(
        algorithm,
        keys.privateKey,
        new TextEncoder().encode(`${head}.${body}`),
      );
      return `Bearer ${head}.${body}.${Base64Url.encode(new Uint8Array(signature))}`;
    });
  const withKeys = (service: HttpClient.HttpClient) =>
    HttpClient.make((request) =>
      request.url === certs
        ? Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({ keys: [{ ...jwk, kid: "google-1" }] }),
            ),
          )
        : service.execute(request),
    );
  return { sign, withKeys };
});
