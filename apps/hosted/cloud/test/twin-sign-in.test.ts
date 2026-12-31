import { passkey } from "@better-auth/passkey";
import { expect } from "@effect/vitest";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { property, tests } from "@executor-js/lab";
import { singleResourceOrigin } from "@executor-js/mcp-auth";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { cloudSso } from "../src/implementation/sso.ts";
import { authDecision } from "../src/infrastructure/accounts-forward.ts";
import declarations from "./twin-sign-in.verifies.ts";

const origin = "https://cloud.example.com";
const organization = "named-organization";

const endpointsWithSsoHooks = [
  { path: "/sign-out", options: { method: "POST" } },
  { path: "/callback/google", options: { method: ["GET", "POST"] } },
];

const endpoints = [
  ...endpointsWithSsoHooks,
  ...Object.values(cloudSso({ removed: () => Promise.resolve(false) }).endpoints),
  ...Object.values(passkey().endpoints),
].flatMap(({ path, options }) =>
  [options.method].flat().map((method) => ({ method, path: path.replace(":providerId", "sso-a") })),
);

const notReached = () => Effect.die("this test does not reach this");

const session = SessionAuthentication.of({
  origin,
  resourceOrigins: singleResourceOrigin(origin),
  current: notReached,
  organization: notReached,
  organizationSlug: notReached,
  membership: notReached,
  removeOrganization: notReached,
  removeUser: notReached,
});

const forwarded = (method: string, path: string) =>
  authDecision(notReached)({ kind: "named", ids: [organization] }).pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(`${origin}/api/auth${path}`, {
          method,
          ...(method === "GET"
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ organizationId: organization }),
              }),
        }),
      ),
    ),
    Effect.provideService(SessionAuthentication, session),
  );

tests(declarations, {
  "front-answers-sign-in-requests": property(
    {},
    () =>
      Effect.gen(function* () {
        const decided = yield* Effect.forEach(endpoints, ({ method, path }) =>
          Effect.map(forwarded(method, path), (forward) => [`${method} ${path}`, forward]),
        );
        expect(decided.length).toBeGreaterThan(20);
        expect(decided.filter(([, forward]) => forward)).toEqual([]);
        expect(yield* forwarded("POST", "/organization/leave")).toBe(true);
      }),
    { runs: 1 },
  ),
});
