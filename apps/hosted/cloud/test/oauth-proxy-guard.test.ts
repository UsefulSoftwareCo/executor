import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { oAuthProxy } from "better-auth/plugins/oauth-proxy";
import { Effect, Schema } from "effect";
import {
  oauthProxyLocationGuard,
  oauthProxyProductionGuard,
} from "../src/implementation/oauth-proxy-guard.ts";
import declarations from "./oauth-proxy-guard.verifies.ts";

const proxySecret = "a-proxy-secret-only-this-test-uses-012345";
const production = "https://production.example";
const text = Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u));

const deployment = (origin: string, errorURL?: string, location?: string) => {
  const own = origin === production;
  return betterAuth({
    baseURL: origin,
    basePath: "/api/auth",
    secret: `a-secret-only-this-test-uses-${origin}`,
    logger: { disabled: true },
    rateLimit: { enabled: false },
    account: { storeStateStrategy: "database" },
    trustedOrigins: [origin, "https://*.preview.example"],
    onAPIError: { errorURL: `${origin}/login` },
    socialProviders: {
      google: {
        clientId: "client",
        clientSecret: "secret",
        redirectURI: `${production}/api/auth/callback/google`,
      },
    },
    databaseHooks: {
      verification: {
        create: {
          before: async (row) =>
            errorURL === undefined
              ? undefined
              : { data: { ...row, value: JSON.stringify({ ...JSON.parse(row.value), errorURL }) } },
        },
      },
    },
    plugins: [
      ...(own ? [oauthProxyProductionGuard(proxySecret)] : []),
      oAuthProxy({
        productionURL: production,
        ...(own ? { currentURL: production } : {}),
        secret: proxySecret,
      }),
      ...(location === undefined
        ? []
        : [
            {
              id: "test-location",
              hooks: {
                after: [
                  {
                    matcher: (context: { path?: string | undefined }) =>
                      context.path === "/callback/:id",
                    handler: createAuthMiddleware(async (context) => {
                      context.setHeader("location", location);
                      throw new APIError("FOUND");
                    }),
                  },
                ],
              },
            },
          ]),
      oauthProxyLocationGuard(),
    ],
  });
};

const signIn = async (origin: string, errorURL?: string) => {
  const response = await deployment(origin, errorURL).handler(
    new Request(`${origin}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ provider: "google", callbackURL: "/login" }),
    }),
  );
  expect(response.status).toBe(200);
  const { url }: { url: string } = await response.json();
  return new URL(url).searchParams.get("state") ?? "";
};

const callback = (state: string, location?: string) =>
  deployment(production, undefined, location).handler(
    new Request(
      `${production}/api/auth/callback/google?${new URLSearchParams({ state, error: "denied" })}`,
    ),
  );

tests(declarations, {
  "proxied-sign-ins-return-to-trusted-deployments": property(
    { name: text, page: text },
    ({ name, page }) =>
      Effect.promise(async () => {
        const preview = `https://${name}.preview.example`;
        for (const [target, expected] of [
          [`${preview}/${page}`, preview],
          [`/${page}`, production],
        ] as const) {
          const response = await callback(await signIn(preview, target));
          expect(response.status, target).toBe(302);
          const location = new URL(response.headers.get("location") ?? "", production);
          expect(location.origin, target).toBe(expected);
          expect(location.pathname, target).toBe(`/${page}`);
          expect(location.searchParams.get("error"), target).toBe("denied");
        }

        const elsewhere = `//${name}.example/${page}`;
        for (const target of [
          `https:${elsewhere}`,
          elsewhere,
          `/.${elsewhere}`,
          `/\t${elsewhere.slice(1)}`,
          "https://",
        ]) {
          const response = await callback(await signIn(preview, target));
          expect([400, 403], target).toContain(response.status);
          expect(response.headers.get("location"), target).toBeNull();
        }

        const untrusted = await callback(await signIn(`https://${name}.example`));
        expect(untrusted.status).toBe(403);
        const unreadable = await callback("0".repeat(64));
        expect(unreadable.status).toBe(400);
      }),
    { runs: 5 },
  ),
  "callback-location-is-trusted": property(
    { name: text, page: text },
    ({ name, page }) =>
      Effect.promise(async () => {
        const answer = async (location: string) =>
          (await callback("unknown", location)).headers.get("location");
        for (const kept of [
          `/${page}`,
          `${production}/${page}`,
          `https://${name}.preview.example/${page}`,
        ])
          expect(await answer(kept)).toBe(kept);
        for (const refused of [
          `//${name}.example/${page}`,
          `https://${name}.example/${page}`,
          `/\t/${name}.example/${page}`,
          "https://",
        ])
          expect(await answer(refused), refused).toBe("/");
      }),
    { runs: 5 },
  ),
});
