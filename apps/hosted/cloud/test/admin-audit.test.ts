import { expect } from "@effect/vitest";
import type { SecurityAuditEvent } from "@executor-js/hosted-server";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { origin, startAuthHost } from "../../server/testing/auth-host.ts";
import { adminAudit } from "../src/implementation/admin-audit.ts";
import { authAudit, type AuditSession } from "../src/implementation/auth-audit.ts";
import declarations from "./admin-audit.verifies.ts";

type Host = Effect.Success<ReturnType<typeof startAuthHost>>;
type Browser = Pick<ReturnType<Host["browser"]>, "send">;

interface Refused {
  readonly event: SecurityAuditEvent;
  readonly session: AuditSession | undefined;
}

const start = Effect.gen(function* () {
  const answered: Array<SecurityAuditEvent> = [];
  const refused: Array<Refused> = [];
  const admin = adminAudit(async (event, session) => void refused.push({ event, session }));
  const host = yield* startAuthHost("operators", {
    plugins: [authAudit(async (event) => void answered.push(event))],
    tables: [],
    observer: admin,
  });
  const ask = (browser: Browser, method: "GET" | "POST", path: string, body?: unknown) =>
    Effect.promise(() =>
      admin.observe(new Request(`${origin}/api/auth${path}`, { method }), () =>
        browser.send(method, path, body),
      ),
    ).pipe(Effect.map(({ status }) => status));
  return { host, answered, refused, ask };
});

const routes = [
  ["GET", "/admin/list-users", "list-users"],
  ["GET", "/admin/list-users?searchValue=someone%40example.com", "list-users"],
  ["POST", "/admin/impersonate-user", "impersonate-user"],
  ["POST", "/admin/set-role", "set-role"],
  ["POST", "/admin/ban-user", "ban-user"],
  ["POST", "/admin/remove-user", "remove-user"],
  ["POST", "/admin/someone%40example.com", "other"],
] as const;

tests(declarations, {
  "every-refusal-recorded-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const { host, answered, refused, ask } = yield* start;
        const outsider = yield* Effect.promise(() => host.person("outsider"));
        for (const [browser, signedIn] of [
          [outsider, outsider.id],
          [host.browser(), undefined],
        ] as const)
          for (const [method, path, route] of routes) {
            const user = route === "other" ? undefined : signedIn;
            refused.length = 0;
            answered.length = 0;
            const body = method === "GET" ? undefined : { userId: host.owner.id, role: "admin" };
            expect(yield* ask(browser, method, path, body), path).toBeGreaterThanOrEqual(400);
            expect(refused, path).toEqual([
              {
                event: {
                  action: "admin.request",
                  outcome: "failure",
                  failure: expect.stringMatching(/^4\d\d$/),
                  detail: { route },
                  user,
                },
                session:
                  user === undefined
                    ? undefined
                    : expect.objectContaining({ id: expect.any(String), user }),
              },
            ]);
            expect(
              answered.filter(({ action }) => action === "admin.request"),
              path,
            ).toEqual([]);
          }
        const visit = yield* Effect.promise(host.impersonate);
        refused.length = 0;
        expect(yield* ask(visit, "GET", "/admin/list-users")).toBe(403);
        expect(refused).toMatchObject([
          {
            event: { action: "admin.request", user: host.owner.id },
            session: { user: host.owner.id, impersonatedBy: host.admin.id },
          },
        ]);
      }),
    { runs: 1 },
  ),
  "changes-name-their-target": property(
    {},
    () =>
      Effect.gen(function* () {
        const { host, answered, refused, ask } = yield* start;
        const { admin, owner } = host;
        answered.length = 0;
        expect(
          yield* ask(admin, "POST", "/admin/set-role", { userId: owner.id, role: "admin" }),
        ).toBe(200);
        expect(
          yield* ask(admin, "POST", "/admin/has-permission", {
            permissions: { user: ["list"] },
          }),
        ).toBe(200);
        expect(yield* ask(admin, "GET", "/admin/list-users")).toBe(200);
        expect(answered).toMatchObject([
          {
            action: "admin.request",
            outcome: "success",
            user: admin.id,
            target: { kind: "user", id: owner.id },
            detail: { route: "set-role", role: "admin" },
          },
          {
            action: "admin.request",
            outcome: "success",
            user: admin.id,
            detail: { route: "list-users" },
          },
        ]);
        expect(refused).toEqual([]);
      }),
    { runs: 1 },
  ),
});
