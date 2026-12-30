import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppId, AppSlug } from "@executor-js/sdk/core";
import { AppReturnPath } from "apps/ui/auth/contracts";
import { Clock, Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { AppUiBaseUrl, HostedAppSessions } from "../src/contracts/app-ui.ts";
import { Principal, SessionAuthentication } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationId, OrganizationSlug } from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import { hostedAppSessions } from "../src/implementation/app-sessions.ts";
import { hostedAppUi } from "../src/implementation/app-ui.ts";
import declarations from "./app-browser-session.verifies.ts";

const app = {
  id: AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303"),
  slug: AppSlug.make("a".repeat(63)),
};
const slug = OrganizationSlug.make("team");
const organization = OrganizationId.make("org_one");
const returnTo = AppReturnPath.make("/notes?view=recent");
const attempt = (origin: string) => ({
  target: { organization, slug, app: app.id, origin },
  returnTo,
});

const rejectStaleCookie = (original: string, requested: string) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const unexpected = async (): Promise<never> => {
      throw new Error("A different origin must be rejected before looking up the parent session");
    };
    const sessions = hostedAppSessions(
      {
        adapter: { findOne: unexpected, findMany: unexpected },
        internalAdapter: {
          createVerificationValue: unexpected,
          consumeVerificationValue: unexpected,
          findVerificationValue: async (identifier) => ({
            identifier,
            id: "app-session",
            createdAt: new Date(now),
            updatedAt: new Date(now),
            expiresAt: new Date(now + 60000),
            value: JSON.stringify({
              kind: "session",
              target: attempt(original).target,
              user: "user-a",
              parent: "session-a",
            }),
          }),
        },
      },
      crypto,
    );
    const rejected = yield* Effect.flip(
      sessions.current(attempt(requested).target, Redacted.make("a".repeat(64))),
    );
    expect(rejected._tag).toBe("UiUnauthorized");
  });

tests(declarations, {
  "isolate-account-origins": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const base of ["https://apps.example.com", "http://localhost:5395"]) {
          const dashboard = base.startsWith("https:")
            ? "https://example.com"
            : "http://localhost:5395";
          const addresses = appAddresses(dashboard, AppUiBaseUrl.make(base));
          const ui = hostedAppUi(addresses);
          const canonical = yield* addresses.origin(app, slug);
          const marker = base.startsWith("https:")
            ? "__Host-executor_isolate_apps=1"
            : "executor_isolate_apps=1";
          const launch = (user: string, cookie: string, open = canonical) =>
            Effect.gen(function* () {
              const url = new URL("/app-auth", dashboard);
              url.searchParams.set("open", open);
              url.searchParams.set("app", app.id);
              const request = HttpServerRequest.fromWeb(new Request(url, { headers: { cookie } }));
              const response = yield* ui.signIn(Effect.die("Expected a redirect")).pipe(
                Effect.provideService(HttpServerRequest.HttpServerRequest, request),
                Effect.provideService(
                  HostedExecutor,
                  Effect.die("The launch must not read app data"),
                ),
                Effect.provideService(
                  GroupDatabase,
                  Effect.die("The launch must not read group data"),
                ),
                Effect.provide([
                  Layer.mock(HostedAppSessions, {}),
                  Layer.mock(SessionAuthentication, {
                    origin: dashboard,
                    resourceOrigins: { mcp: [dashboard], api: [dashboard] },
                    current: () =>
                      Effect.succeed(
                        Principal.make({
                          userId: Principal.fields.userId.make(user),
                          sessionId: Principal.fields.sessionId.make("session"),
                          name: "Viewer",
                        }),
                      ),
                  }),
                ]),
              );
              expect(response.status).toBe(302);
              expect(response.headers["cache-control"]).toBe("no-store");
              return response.headers.location ?? "";
            });

          expect(yield* launch("user-a", "")).toBe(canonical);
          const first = yield* launch("user-a", marker);
          const second = yield* launch("user-b", marker);
          expect(new Set([canonical, first, second]).size).toBe(3);
          expect(yield* launch("user-a", marker)).toBe(first);
          expect(first).not.toContain("user-a");
          expect(second).not.toContain("user-b");
          expect(yield* launch("user-b", marker, "https://elsewhere.example")).toBe(
            "/app-auth?failure=forbidden",
          );
          expect(yield* launch("user-b", marker, first)).toBe("/app-auth?failure=forbidden");
          expect(Option.getOrThrow(addresses.fromHost(new URL(canonical).host)).find).toEqual({
            slug: app.slug,
          });
          for (const origin of [first, second]) {
            const url = new URL(origin);
            const [label, ...suffix] = url.host.split(".");
            expect(label).toMatch(/^[a-z0-9-]{1,63}$/u);
            expect(suffix.join(".")).toBe(`team.${new URL(base).host}`);
            expect(Option.getOrThrow(addresses.fromHost(url.host))).toEqual({
              find: { ids: [app.id] },
              slug,
              origin,
            });
          }

          yield* rejectStaleCookie(canonical, second);
          yield* rejectStaleCookie(first, second);
          const switched = { isolatedUser: "user-b" };
          expect(yield* addresses.signInRedirect(app, attempt(second), switched)).toBeUndefined();
          expect(yield* addresses.signInRedirect(app, attempt(first), switched)).toBe(
            second + returnTo,
          );
          expect(yield* addresses.signInRedirect(app, attempt(canonical), switched)).toBe(
            second + returnTo,
          );
          expect(
            yield* addresses.signInRedirect(app, attempt(canonical), { isolatedUser: undefined }),
          ).toBeUndefined();
          expect(
            yield* addresses.signInRedirect(app, attempt(canonical), undefined),
          ).toBeUndefined();
          expect(
            yield* Effect.flip(addresses.signInRedirect(app, attempt(first), undefined)),
          ).toMatchObject({ _tag: "UiForbidden" });
          const crossOrigin = HttpServerRequest.fromWeb(
            new Request(second, {
              method: "POST",
              headers: { host: new URL(second).host, origin: first },
            }),
          );
          expect(
            yield* ui.address.check.pipe(
              Effect.provideService(HttpServerRequest.HttpServerRequest, crossOrigin),
              Effect.flip,
            ),
          ).toMatchObject({ status: 403 });
        }
      }),
    { runs: 1 },
  ),
});
