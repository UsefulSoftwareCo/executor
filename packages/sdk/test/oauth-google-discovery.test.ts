import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { makeOAuthProtocol } from "../src/implementation/oauth-protocol.ts";
import declarations from "./oauth-google-discovery.verifies.ts";

const metadataPath = "/.well-known/oauth-authorization-server";

const discovering = (origin: string, discover: string, scopes?: string[]) =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const answer = (url: URL) => {
      if (url.pathname === "/")
        return new Response(null, { status: 302, headers: { location: `${origin}/ServiceLogin` } });
      if (!url.pathname.startsWith(metadataPath)) return new Response(null, { status: 404 });
      return Response.json({
        issuer: origin + url.pathname.slice(metadataPath.length),
        authorization_endpoint: `${origin}/o/oauth2/v2/auth`,
        token_endpoint: "https://oauth2.googleapis.com/token",
        code_challenge_methods_supported: ["plain", "S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      });
    };
    const httpClient = HttpClient.make((request, url) => {
      asked.push(url.href);
      return Effect.succeed(HttpClientResponse.fromWeb(request, answer(url)));
    });
    const settings = yield* makeOAuthProtocol({
      httpClient,
      clientName: "Executor",
      urlPolicy: { allowLoopbackHttp: false, allowedHttpOrigins: [] },
    }).discover({
      type: "oauth2",
      discover,
      response: {},
      ...(scopes === undefined ? {} : { scopes }),
    });
    return { asked, settings };
  });

tests(declarations, {
  "one-lookup": property(
    {},
    () =>
      Effect.gen(function* () {
        const google = "https://accounts.google.com";
        const other = "https://accounts.example.com";
        const mail = ["https://mail.google.com/"];
        for (const scopes of [mail, undefined]) {
          const everyLookup = yield* discovering(other, other, scopes);
          expect(everyLookup.asked).toEqual([
            `${other}/`,
            `${other}/.well-known/oauth-protected-resource`,
            `${other}${metadataPath}`,
          ]);
          for (const discover of [google, `${google}/`]) {
            const { asked, settings } = yield* discovering(google, discover, scopes);
            expect(asked).toEqual([`${google}${metadataPath}`]);
            expect(JSON.stringify(settings).replaceAll(google, other)).toBe(
              JSON.stringify(everyLookup.settings),
            );
          }
        }
        for (const lookalike of [
          "https://accounts.google.com.example.com",
          "https://accounts.google.com:8443",
        ])
          expect((yield* discovering(lookalike, lookalike, mail)).asked).toHaveLength(3);
        const withPath = yield* discovering(google, `${google}/other`, mail);
        expect(withPath.asked).toContain(`${google}/other`);
      }),
    { runs: 1 },
  ),
});
