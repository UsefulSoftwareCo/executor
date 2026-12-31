import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { credentialFetch, credentialKey } from "../src/implementation/credential-handles.ts";
import declarations from "./proxied-challenges.verifies.ts";

const metadata = "https://service.example/.well-known/oauth-protected-resource";
const limit = 8192;

const answered = (status: number, challenges: ReadonlyArray<string>, reported = status) =>
  Effect.gen(function* () {
    const key = yield* credentialKey("test key");
    const omitted: Array<number> = [];
    const response = yield* Effect.promise(() =>
      credentialFetch(new Request("https://service.example/items"), {
        app: "app_1",
        key,
        egress: { refusePrivateAddresses: false, selfOrigin: undefined, privateOrigins: [] },
        challengeOmitted: (characters) => omitted.push(characters),
        send: async () =>
          Object.defineProperty(
            new Response("not today", {
              status,
              headers: [
                ["retry-after", "5"],
                ...challenges.map((challenge): [string, string] => ["www-authenticate", challenge]),
              ],
            }),
            "status",
            { value: reported },
          ),
      }),
    );
    const text = yield* Effect.promise(() => response.text());
    return { response, text, omitted };
  });

tests(declarations, {
  "whole-or-absent": property(
    {
      status: Schema.Literals([200, 401, 403, 503]),
      schemes: Schema.Array(Schema.Literals(["Basic", "DPoP", "Digest"])).check(
        Schema.isMaxLength(3),
      ),
      over: Schema.Int.check(Schema.isBetween({ minimum: -limit + 400, maximum: 2000 })),
    },
    ({ status, schemes, over }) =>
      Effect.gen(function* () {
        const others = schemes.map((scheme) => `${scheme} realm="files"`);
        const bearer = (words: string) =>
          `Bearer resource_metadata="${metadata}", error="insufficient_scope", error_description="${words}"`;
        const joined = (words: string) => [...others, bearer(words)].join(", ");
        for (const extra of [over, 0, 1]) {
          const words = "w".repeat(limit + extra - joined("").length);
          const { response, text, omitted } = yield* answered(status, [...others, bearer(words)]);
          expect(response.headers.get("www-authenticate")).toBe(extra > 0 ? null : joined(words));
          expect(omitted).toEqual(extra > 0 ? [limit + extra] : []);
          expect(response.status).toBe(status);
          expect(response.headers.get("retry-after")).toBe("5");
          expect(text).toBe("not today");
        }
        const upgraded = yield* answered(200, ["w".repeat(limit + 1)], 101);
        expect(upgraded.response.headers.get("www-authenticate")).toBeNull();
        expect(upgraded.response.status).toBe(502);
      }),
  ),
});
