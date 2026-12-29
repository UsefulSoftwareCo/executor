import { expect } from "@effect/vitest";
import { exactCookies } from "@executor-js/hosted-server/browser/contracts";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { databaseHostAt } from "../testing/database-host.ts";
import declarations from "./sign-in-cookies.verifies.ts";

const secure = "https://dashboard.example.com";
const plain = "http://dashboard.lan:4400";
const owner = { email: "owner@example.com", password: "password-123456" };
const other = Schema.String.check(Schema.isPattern(/^[a-z]{1,12}=[a-z0-9]{0,12}$/u));
const heldByAnyHeader = ["\v", "\f", "\u00a0"];
const trimmedByJavaScript = [
  ...heldByAnyHeader,
  ..."\n\r\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a",
  ..."\u2028\u2029\u202f\u205f\u3000\ufeff",
];
const blanksInside = `other=1${" \t".repeat(120_000)}2`;
const Session = Schema.NullOr(Schema.Struct({ user: Schema.Struct({ name: Schema.String }) }));
const everywhere = (name: string | null) => ({ dashboard: name, endpoint: name });

const signedIn = (origin: string) =>
  Effect.gen(function* () {
    const host = yield* databaseHostAt(origin);
    const post = (path: string, body: unknown, cookie = "") =>
      Effect.map(
        host.send(
          new Request(`${origin}/api/auth${path}`, {
            method: "POST",
            headers: { origin, cookie, "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
        (response) => {
          expect(response.status).toBe(200);
          return response.headers.getSetCookie().map((set) => {
            const [pair = "", ...attributes] = set.split("; ");
            const at = pair.indexOf("=");
            return { name: pair.slice(0, at), value: pair.slice(at + 1), attributes };
          });
        },
      );
    const session = yield* post("/sign-in/email", owner);
    const cookies = session.map(({ name, value }) => `${name}=${value}`).join("; ");
    const added = yield* post("/device-accounts/add", {}, cookies);
    const reads = (cookie: string) =>
      Effect.all({
        dashboard: host.signedInAs(new Headers({ cookie })),
        endpoint: host
          .send(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }))
          .pipe(
            Effect.flatMap((response) => Effect.promise(() => response.json())),
            Effect.flatMap(Schema.decodeUnknownEffect(Session)),
            Effect.map((session) => session?.user.name ?? null),
            Effect.orDie,
          ),
      });
    return { session, added, reads };
  });

tests(declarations, {
  "belong-to-one-host": property(
    {},
    () =>
      Effect.gen(function* () {
        const https = yield* signedIn(secure);
        for (const { name, attributes } of [...https.session, ...https.added]) {
          expect(name).toMatch(/^__Host-/u);
          expect(attributes).toEqual(expect.arrayContaining(["Path=/", "HttpOnly", "Secure"]));
          expect(attributes.join()).not.toMatch(/Domain=/u);
        }
        const http = yield* signedIn(plain);
        for (const { name, attributes } of [...http.session, ...http.added]) {
          expect(name).not.toMatch(/^__/u);
          expect(attributes).not.toContain("Secure");
        }
        for (const { session, reads } of [https, http])
          expect(
            yield* reads(session.map(({ name, value }) => `${name}=${value}`).join("; ")),
          ).toEqual(everywhere("Owner"));
      }),
    { runs: 1 },
  ),
  "read-by-exact-name": property(
    {
      surroundings: Schema.NonEmptyArray(
        Schema.Struct({ before: Schema.Array(other), after: Schema.Array(other) }),
      ),
    },
    ({ surroundings }) =>
      Effect.gen(function* () {
        const { session, reads } = yield* signedIn(secure);
        const own = session.find(({ name }) => name.endsWith(".session_token"));
        const value = own?.value ?? "";
        const name = own?.name ?? "";
        const bare = name.replace(/^__Host-/u, "");
        for (const { before, after } of surroundings) {
          const among = (pair: string) => reads([...before, pair, ...after].join("; "));
          expect(yield* among(`${name}=${value}`)).toEqual(everywhere("Owner"));
          for (const different of [
            bare,
            `__Secure-${bare}`,
            ...heldByAnyHeader.map((space) => space + name),
          ])
            expect(yield* among(`${different}=${value}`)).toEqual(everywhere(null));
          for (const space of trimmedByJavaScript)
            expect(exactCookies([...before, `${space}${name}=${value}`, ...after].join("; "))).toBe(
              [...before, ...after].join("; "),
            );
        }
        for (let header = 0; header < 10; header += 1)
          expect(exactCookies(blanksInside) === blanksInside).toBe(true);
      }),
    { runs: 1 },
  ),
});
