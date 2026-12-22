import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "@libsql/client";
import { afterAll, beforeAll, expect, test } from "@effect/vitest";

import { mintInviteCode } from "./testing/mint-invite";

const dataDir = mkdtempSync(join(tmpdir(), "eh-redeem-"));
process.env.EXECUTOR_DATA_DIR = dataDir;
process.env.BETTER_AUTH_SECRET = "invite-redemption-secret-0123456789-abcdef";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_EMAIL = "admin@redeem.test";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_PASSWORD = "admin-pass-123456";
process.env.EXECUTOR_DISABLE_AUTH_RATE_LIMIT = "true";

const BASE = "http://localhost:4788";
let handler!: (request: Request) => Promise<Response>;
let dispose: () => Promise<void> = async () => {};
beforeAll(async () => {
  const { makeSelfHostApiHandler } = await import("./app");
  ({ handler, dispose } = await makeSelfHostApiHandler());
});
afterAll(() => dispose());

const signUp = (email: string, inviteCode: string) =>
  handler(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ name: email, email, password: "password-12345678", inviteCode }),
    }),
  );

const query = async (sql: string, args: string[] = []) => {
  const db = createClient({ url: `file:${join(dataDir, "data.db")}` });
  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: the client must close even when a statement fails
  try {
    return (await db.execute({ sql, args })).rows;
  } finally {
    db.close();
  }
};

const leftovers = async (pattern: string) => {
  const [row] = await query(
    `SELECT (SELECT COUNT(*) FROM user WHERE email LIKE ?1) AS users,
            (SELECT COUNT(*) FROM member JOIN user ON user.id = member."userId"
              WHERE user.email LIKE ?1) AS members,
            (SELECT COUNT(*) FROM session WHERE "userId" NOT IN (SELECT id FROM user)) AS sessions`,
    [pattern],
  );
  return {
    users: Number(row?.users),
    members: Number(row?.members),
    orphans: Number(row?.sessions),
  };
};

test("an invite admits one person", async () => {
  for (let round = 0; round < 5; round += 1) {
    const code = await mintInviteCode(handler, "admin");
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) => signUp(`r${round}-${index}@redeem.test`, code)),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 403, 403, 403, 403, 403,
    ]);
    // The others leave no account behind.
    expect(await leftovers(`r${round}-%`)).toEqual({ users: 1, members: 1, orphans: 0 });
  }
});

test("someone an invite did not admit can join with another", async () => {
  const code = await mintInviteCode(handler);
  const emails = ["again-0@redeem.test", "again-1@redeem.test"];
  const responses = await Promise.all(emails.map((email) => signUp(email, code)));
  const loser = emails[responses.findIndex((response) => response.status !== 200)]!;
  expect((await signUp(loser, await mintInviteCode(handler))).status).toBe(200);
});

test("a failed sign-up leaves the invite usable", async () => {
  // Fail each write a sign-up makes, one at a time.
  for (const table of ["user", "account", "session", "member"]) {
    const code = await mintInviteCode(handler);
    const email = `fail-${table}@redeem.test`;
    await query(
      `CREATE TRIGGER fail_write BEFORE INSERT ON "${table}" BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );
    const failed = await signUp(email, code);
    await query("DROP TRIGGER fail_write");
    expect(failed.status, table).toBeGreaterThanOrEqual(400);
    expect(await failed.text(), table).not.toMatch(/disk full|sql/i);
    expect(await leftovers(`fail-${table}%`), table).toEqual({ users: 0, members: 0, orphans: 0 });
    expect((await signUp(email, code)).status, `${table}, retried`).toBe(200);
  }
});
