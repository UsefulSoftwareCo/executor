import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, expect, test } from "@effect/vitest";

import { mintInviteCode } from "../testing/mint-invite";
import { ROUTE_POLICIES, type RoutePolicy } from "./route-policy";

process.env.EXECUTOR_DATA_DIR = mkdtempSync(join(tmpdir(), "eh-policy-"));
process.env.BETTER_AUTH_SECRET = "route-policy-secret-0123456789-abcdefghij";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_EMAIL = "admin@policy.test";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_PASSWORD = "admin-pass-123456";
process.env.EXECUTOR_DISABLE_AUTH_RATE_LIMIT = "true";

const { makeSelfHostApp } = await import("../app");
const { toWebHandler, betterAuth, closeDb } = await makeSelfHostApp();
const web = toWebHandler();
afterAll(async () => {
  await web.dispose();
  await closeDb();
});

const BASE = "http://localhost:4788";

interface Route {
  readonly path: string;
  readonly method: string;
}

const mounted: readonly Route[] = Object.values(betterAuth.auth.api).flatMap((endpoint) => {
  const { path, options } = endpoint as {
    readonly path?: string;
    readonly options?: { readonly method?: string | readonly string[] };
  };
  if (path === undefined) return [];
  return [options?.method ?? "GET"].flat().map((method) => ({ path, method }));
});

const call = (route: Route, headers: Record<string, string>) =>
  web.handler(
    new Request(`${BASE}/api/auth${route.path.replace(/:\w+/g, "x")}`, {
      method: route.method,
      headers: { origin: BASE, "content-type": "application/json", ...headers },
      ...(route.method === "GET" ? {} : { body: "{}" }),
    }),
  );

test("every mounted route has a policy, and no policy is left over", () => {
  const paths = [...new Set(mounted.map((route) => route.path))].sort();
  expect(paths.length).toBeGreaterThan(70);
  expect(
    Object.keys(ROUTE_POLICIES)
      .filter((path) => path !== "/")
      .sort(),
  ).toEqual(paths);
});

test("each route follows its policy", async () => {
  const inviteCode = await mintInviteCode(web.handler);
  const signUp = await web.handler(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({
        name: "Gone",
        email: "gone@policy.test",
        password: "password-12345678",
        inviteCode,
      }),
    }),
  );
  const headers = { authorization: `Bearer ${signUp.headers.get("set-auth-token") ?? ""}` };
  const { adapter } = await betterAuth.auth.$context;
  const user = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "email", value: "gone@policy.test" }],
  });
  await adapter.delete({ model: "member", where: [{ field: "userId", value: user!.id }] });

  // What each policy answers: [non-member, signed out]. `null`: up to the route.
  const answers: Record<RoutePolicy, readonly [number | null, number | null]> = {
    open: [null, null],
    session: [null, 401],
    member: [403, 401],
    memberOrAnonymous: [403, null],
    admin: [403, 401],
    grant: [null, null],
    server: [404, 404],
    off: [404, 404],
  };
  const expected: Record<string, readonly (number | null)[]> = {};
  const actual: Record<string, readonly (number | null)[]> = {};
  // Signing out would end the session the other routes are tested with.
  for (const route of mounted.filter(({ path }) => path !== "/sign-out")) {
    const label = `${route.method} ${route.path}`;
    const want = answers[ROUTE_POLICIES[route.path]!];
    const got = [(await call(route, headers)).status, (await call(route, {})).status];
    expected[label] = want;
    actual[label] = want.map((status, index) => (status === null ? null : got[index]!));
  }
  // The one switched-off route that says why.
  expected["POST /admin/impersonate-user"] = [403, 403];
  expect(actual).toEqual(expected);
});
