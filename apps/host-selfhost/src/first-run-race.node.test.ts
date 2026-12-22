import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, expect, test } from "@effect/vitest";

// A fresh instance with no bootstrap admin: the first sign-up claims it.
process.env.EXECUTOR_DATA_DIR = mkdtempSync(join(tmpdir(), "eh-race-"));
process.env.BETTER_AUTH_SECRET = "first-run-race-secret-0123456789-abcdefghij";
process.env.EXECUTOR_DISABLE_AUTH_RATE_LIMIT = "true";
delete process.env.EXECUTOR_BOOTSTRAP_ADMIN_EMAIL;
delete process.env.EXECUTOR_BOOTSTRAP_ADMIN_PASSWORD;

const { makeSelfHostApiHandler } = await import("./app");
const { handler, dispose } = await makeSelfHostApiHandler();
afterAll(() => dispose());

const BASE = "http://localhost:4788";

test("an instance is claimed once", async () => {
  const signUp = (index: number) =>
    handler(
      new Request(`${BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE },
        body: JSON.stringify({
          name: `u${index}`,
          email: `u${index}@race.test`,
          password: "password-12345678",
        }),
      }),
    );
  const responses = await Promise.all([0, 1, 2, 3, 4].map(signUp));
  const statuses = await Promise.all(
    responses.map(async (response) => {
      const headers = { authorization: `Bearer ${response.headers.get("set-auth-token") ?? ""}` };
      const admin = await handler(new Request(`${BASE}/api/admin/users`, { headers }));
      const api = await handler(new Request(`${BASE}/api/connections`, { headers }));
      return `${response.status} ${admin.status}/${api.status}`;
    }),
  );
  expect(statuses.sort()).toEqual([
    "200 200/200",
    ...Array.from({ length: 4 }, () => "403 401/401"),
  ]);
});
