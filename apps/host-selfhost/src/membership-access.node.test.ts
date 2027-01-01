import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "@libsql/client";
import { afterAll, beforeAll, describe, expect, test } from "@effect/vitest";

import { mintInviteCode } from "./testing/mint-invite";

// Access follows the CURRENT membership, on the real production composition.
const dataDir = mkdtempSync(join(tmpdir(), "eh-removed-"));
process.env.EXECUTOR_DATA_DIR = dataDir;
process.env.BETTER_AUTH_SECRET = "removed-member-secret-0123456789-abcdefghij";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_EMAIL = "admin@removed.test";
process.env.EXECUTOR_BOOTSTRAP_ADMIN_PASSWORD = "admin-pass-123456";
process.env.EXECUTOR_DISABLE_AUTH_RATE_LIMIT = "true";

const BASE = "http://localhost:4788";
const PASSWORD = "password-12345678";

let handler!: (request: Request) => Promise<Response>;
let dispose: () => Promise<void> = async () => {};

beforeAll(async () => {
  const { makeSelfHostApiHandler } = await import("./app");
  const app = await makeSelfHostApiHandler();
  handler = app.handler;
  dispose = app.dispose;
});
afterAll(() => dispose());

type Headers_ = Record<string, string>;
const bearer = (token: string): Headers_ => ({ authorization: `Bearer ${token}` });

const send = (method: string, path: string, headers: Headers_ = {}, body?: unknown) =>
  handler(
    new Request(`${BASE}${path}`, {
      method,
      headers: { origin: BASE, "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

const json = async <A>(response: Response): Promise<A> => (await response.json()) as A;

interface Session {
  readonly token: string;
  readonly cookie: string;
}

const sessionFrom = (response: Response): Session => ({
  token: response.headers.get("set-auth-token") ?? "",
  cookie: response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0]!)
    .join("; "),
});

const signIn = (email: string, password = PASSWORD) =>
  send("POST", "/api/auth/sign-in/email", {}, { email, password });

const signInOwner = async (): Promise<Session> =>
  sessionFrom(await signIn("admin@removed.test", "admin-pass-123456"));

const join_ = async (email: string): Promise<Session> => {
  const inviteCode = await mintInviteCode(handler);
  const response = await send(
    "POST",
    "/api/auth/sign-up/email",
    {},
    { email, password: PASSWORD, name: email, inviteCode },
  );
  expect(response.status).toBe(200);
  return sessionFrom(response);
};

interface Member {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
}

const memberByEmail = async (token: string, email: string): Promise<Member> => {
  const { members } = await json<{ members: Member[] }>(
    await send("GET", "/api/account/members", bearer(token)),
  );
  const member = members.find((entry) => entry.email === email);
  expect(member).toBeDefined();
  return member!;
};

const remove = async (token: string, email: string) => {
  const member = await memberByEmail(token, email);
  const response = await send("DELETE", `/api/account/members/${member.id}`, bearer(token));
  expect(response.status).toBe(200);
};

const createApiKey = async (token: string): Promise<string> => {
  const response = await send("POST", "/api/account/api-keys", bearer(token), { name: "laptop" });
  expect(response.status).toBe(200);
  return (await json<{ value: string }>(response)).value;
};

const mcp = (token: string, body: unknown, sessionId?: string, query = "") =>
  send(
    "POST",
    `/mcp${query}`,
    {
      ...bearer(token),
      accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body,
  );

const initialize = (token: string, query = "") =>
  mcp(
    token,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    },
    undefined,
    query,
  );

const execute = (token: string, sessionId: string, code: string, query = "") =>
  mcp(
    token,
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "execute", arguments: { code } },
    },
    sessionId,
    query,
  );

const REDIRECT = "http://localhost:9999/callback";
const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

const tokenRequest = (fields: Record<string, string>) =>
  handler(
    new Request(`${BASE}/api/auth/mcp/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }),
  );

/** Approve an MCP client and return the still-unused code's exchange. */
const startMcpAuthorization = async (cookie: string) => {
  const registered = await json<{ client_id: string }>(
    await send(
      "POST",
      "/api/auth/mcp/register",
      {},
      {
        client_name: "test-client",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    ),
  );
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: registered.client_id,
    redirect_uri: REDIRECT,
    code_challenge: b64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
    scope: "openid offline_access",
  });
  const authorize = await send("GET", `/api/auth/mcp/authorize?${query}`, { cookie });
  const consentCode = new URL(authorize.headers.get("location") ?? "", BASE).searchParams.get(
    "consent_code",
  );
  const consent = await json<{ redirectURI: string }>(
    await send(
      "POST",
      "/api/auth/oauth2/consent",
      { cookie },
      { accept: true, consent_code: consentCode },
    ),
  );
  return () =>
    tokenRequest({
      grant_type: "authorization_code",
      code: new URL(consent.redirectURI).searchParams.get("code") ?? "",
      redirect_uri: REDIRECT,
      client_id: registered.client_id,
      code_verifier: verifier,
    }).then((response) => {
      expect(clientIds.push(registered.client_id)).toBeGreaterThan(0);
      return response;
    });
};
const clientIds: string[] = [];

const authorizeMcp = async (cookie: string) => {
  const exchange = await startMcpAuthorization(cookie);
  const tokens = await json<{ access_token: string; refresh_token: string }>(await exchange());
  return { clientId: clientIds.at(-1)!, ...tokens };
};

describe("after a removal", () => {
  test("the API refuses", async () => {
    const owner = await signInOwner();
    const alice = await join_("alice@removed.test");
    const apiKey = await createApiKey(alice.token);
    const credentials: ReadonlyArray<readonly [string, Headers_]> = [
      ["session token", bearer(alice.token)],
      ["session cookie", { cookie: alice.cookie }],
      ["API key as bearer", bearer(apiKey)],
      ["API key header", { "x-api-key": apiKey }],
    ];
    for (const [name, headers] of credentials) {
      expect((await send("GET", "/api/connections", headers)).status, `${name} before`).toBe(200);
    }

    await remove(owner.token, "alice@removed.test");

    for (const [name, headers] of credentials) {
      expect((await send("GET", "/api/connections", headers)).status, `${name} after`).toBe(403);
      const run = await send("POST", "/api/executions", headers, { code: "return 6 * 7" });
      expect(run.status, `${name} execute after`).toBe(403);
    }

    const again = sessionFrom(await signIn("alice@removed.test"));
    expect(again.token).not.toBe("");
    expect((await send("GET", "/api/connections", bearer(again.token))).status).toBe(403);

    // The account plane says who they are and that they belong to nothing.
    const me = await send("GET", "/api/account/me", bearer(again.token));
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { email: "alice@removed.test" },
      organization: null,
    });
    for (const [method, path, body] of [
      ["GET", "/api/account/members", undefined],
      ["GET", "/api/account/api-keys", undefined],
      ["GET", "/api/account/org-api-keys", undefined],
      ["GET", "/api/account/roles", undefined],
      ["POST", "/api/account/api-keys", { name: "new" }],
    ] as const) {
      expect((await send(method, path, bearer(again.token), body)).status, path).toBe(403);
    }
  });

  test("MCP refuses", async () => {
    const owner = await signInOwner();
    const mona = await join_("mona@removed.test");
    const apiKey = await createApiKey(mona.token);
    const oauth = await authorizeMcp(mona.cookie);
    const opened: Array<readonly [string, string]> = [];
    for (const token of [apiKey, oauth.access_token]) {
      const response = await initialize(token);
      expect(response.status).toBe(200);
      opened.push([token, response.headers.get("mcp-session-id") ?? ""]);
    }

    await remove(owner.token, "mona@removed.test");

    for (const [token, sessionId] of opened) {
      expect((await initialize(token)).status).toBe(403);
      expect((await execute(token, sessionId, "return 6 * 7")).status).toBe(403);
    }
    const refreshed = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: oauth.refresh_token,
      client_id: oauth.clientId,
    });
    expect(refreshed.status).toBe(401);
  });

  test("approvals refuse", async () => {
    const owner = await signInOwner();
    const paul = await join_("paul@removed.test");
    const apiKey = await createApiKey(paul.token);
    const policy = await send("POST", "/api/policies", bearer(owner.token), {
      owner: "org",
      pattern: "executor.coreTools.policies.list",
      action: "require_approval",
    });
    expect(policy.status).toBe(200);

    const query = "?elicitation_mode=browser";
    const sessionId = (await initialize(apiKey, query)).headers.get("mcp-session-id") ?? "";
    const text = await execute(
      apiKey,
      sessionId,
      "return JSON.stringify(await tools.executor.coreTools.policies.list({}));",
      query,
    ).then((response) => response.text());
    const executionId = text.match(/"executionId":"([^"]+)"/)?.[1] ?? "";
    expect(executionId).not.toBe("");
    const path = `/api/mcp-sessions/${sessionId}/executions/${executionId}`;
    expect((await send("GET", path, { cookie: paul.cookie })).status).toBe(200);

    await remove(owner.token, "paul@removed.test");

    expect((await send("GET", path, { cookie: paul.cookie })).status).toBe(403);
    const decision = await send(
      "POST",
      `${path}/resume`,
      { cookie: paul.cookie },
      { action: "accept", content: {} },
    );
    expect(decision.status).toBe(403);
  });

  test("access returns once an admin adds the person back", async () => {
    const owner = await signInOwner();
    const rita = await join_("rita@removed.test");
    await remove(owner.token, "rita@removed.test");
    expect((await send("GET", "/api/connections", bearer(rita.token))).status).toBe(403);

    const invitation = await json<{ id: string }>(
      await send("POST", "/api/auth/organization/invite-member", bearer(owner.token), {
        email: "rita@removed.test",
        role: "member",
      }),
    );
    const accepted = await send(
      "POST",
      "/api/auth/organization/accept-invitation",
      bearer(rita.token),
      { invitationId: invitation.id },
    );
    expect(accepted.status).toBe(200);
    expect((await send("GET", "/api/connections", bearer(rita.token))).status).toBe(200);
  });
});

test("an invitation adds one membership", async () => {
  const owner = await signInOwner();
  const ivy = await join_("ivy@removed.test");
  await remove(owner.token, "ivy@removed.test");
  const invitation = await json<{ id: string }>(
    await send("POST", "/api/auth/organization/invite-member", bearer(owner.token), {
      email: "ivy@removed.test",
      role: "admin",
    }),
  );
  const accept = () =>
    send("POST", "/api/auth/organization/accept-invitation", bearer(ivy.token), {
      invitationId: invitation.id,
    });
  const responses = await Promise.all([accept(), accept(), accept(), accept()]);
  expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
  for (const response of responses) {
    expect(await response.text()).not.toMatch(/sqlite|constraint/i);
  }
  const { members } = await json<{ members: Member[] }>(
    await send("GET", "/api/account/members", bearer(owner.token)),
  );
  expect(members.filter((member) => member.email === "ivy@removed.test")).toHaveLength(1);
  await remove(owner.token, "ivy@removed.test");
  expect((await send("GET", "/api/connections", bearer(ivy.token))).status).toBe(403);
});

test("auth routes require a membership", async () => {
  const owner = await signInOwner();
  const nina = await join_("nina@removed.test");
  const apiKey = await createApiKey(nina.token);
  const oauth = await authorizeMcp(nina.cookie);
  const device = await json<{ user_code: string }>(
    await send("POST", "/api/auth/device/code", {}, { client_id: "executor-cli" }),
  );
  await remove(owner.token, "nina@removed.test");

  for (const headers of [bearer(nina.token), { cookie: nina.cookie }, { "x-api-key": apiKey }]) {
    for (const [method, path, body] of [
      ["POST", "/api/auth/api-key/create", { name: "again" }],
      ["GET", "/api/auth/api-key/list", undefined],
      ["POST", "/api/auth/device/approve", { userCode: device.user_code }],
      ["GET", "/api/auth/mcp/authorize?client_id=x&response_type=code", undefined],
      ["POST", "/api/auth/oauth2/consent", { accept: true, consent_code: "x" }],
      ["POST", "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "x" }],
      ["GET", "/api/auth/organization/list", undefined],
    ] as const) {
      expect((await send(method, path, headers, body)).status, path).toBe(403);
    }
  }
  const refreshed = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: oauth.refresh_token,
    client_id: oauth.clientId,
  });
  expect(refreshed.status).toBe(401);

  // Still open: seeing who they are, signing out, and signing in.
  expect((await send("GET", "/api/auth/get-session", bearer(nina.token))).status).toBe(200);
  expect((await signIn("nina@removed.test")).status).toBe(200);
  expect((await send("POST", "/api/auth/sign-out", { cookie: nina.cookie }, {})).status).toBe(200);
});

test("an invitation needs a current admin behind it", async () => {
  const owner = await signInOwner();
  const adminInvite = await mintInviteCode(handler, "admin");
  const signUp = (email: string, inviteCode: string) =>
    send(
      "POST",
      "/api/auth/sign-up/email",
      {},
      { email, password: PASSWORD, name: email, inviteCode },
    );
  const mal = sessionFrom(await signUp("mal@removed.test", adminInvite));
  const codes: string[] = [];
  for (let index = 0; index < 2; index += 1) {
    const invite = await send("POST", "/api/admin/invites", bearer(mal.token), { role: "admin" });
    codes.push((await json<{ code: string }>(invite)).code);
  }
  const eve = await join_("eve@removed.test");
  await remove(owner.token, "eve@removed.test");
  const invitation = await json<{ id: string }>(
    await send("POST", "/api/auth/organization/invite-member", bearer(mal.token), {
      email: "eve@removed.test",
      role: "admin",
    }),
  );

  const malMember = await memberByEmail(owner.token, "mal@removed.test");
  const demoted = await send(
    "PATCH",
    `/api/account/members/${malMember.id}/role`,
    bearer(owner.token),
    { roleSlug: "member" },
  );
  expect(demoted.status).toBe(200);
  expect((await signUp("sock1@removed.test", codes[0]!)).status).toBe(403);
  await remove(owner.token, "mal@removed.test");
  expect((await signUp("sock2@removed.test", codes[1]!)).status).toBe(403);
  const accepted = await send(
    "POST",
    "/api/auth/organization/accept-invitation",
    bearer(eve.token),
    { invitationId: invitation.id },
  );
  expect(accepted.status).toBe(403);
  expect((await send("GET", "/api/connections", bearer(eve.token))).status).toBe(403);
});

test("a token grant requires a membership", async () => {
  const owner = await signInOwner();
  const kim = await join_("kim@removed.test");
  const exchange = await startMcpAuthorization(kim.cookie);
  const device = await json<{ device_code: string; user_code: string }>(
    await send("POST", "/api/auth/device/code", {}, { client_id: "executor-cli" }),
  );
  // The console opens the code before approving it.
  await send("GET", `/api/auth/device?user_code=${device.user_code}`, { cookie: kim.cookie });
  const approved = await send(
    "POST",
    "/api/auth/device/approve",
    { cookie: kim.cookie },
    { userCode: device.user_code },
  );
  expect(approved.status).toBe(200);
  const oauth = await authorizeMcp(kim.cookie);

  await remove(owner.token, "kim@removed.test");

  const token = await exchange();
  expect(token.status).toBe(401);
  expect(await token.text()).not.toContain("access_token");
  const deviceToken = await send(
    "POST",
    "/api/auth/device/token",
    {},
    {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: "executor-cli",
    },
  );
  expect(deviceToken.status).toBe(401);
  expect(await deviceToken.text()).not.toContain("access_token");

  for (const accessToken of [oauth.access_token, (await authorizeMcp(owner.cookie)).access_token]) {
    const grant = await send("GET", "/api/auth/mcp/get-session", bearer(accessToken));
    expect(grant.status).toBe(404);
    expect(await grant.text()).not.toContain("refreshToken");
  }
});

const withDb = async <A>(run: (db: ReturnType<typeof createClient>) => Promise<A>): Promise<A> => {
  const db = createClient({ url: `file:${join(dataDir, "data.db")}` });
  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: the client must close even when an assertion fails
  try {
    return await run(db);
  } finally {
    db.close();
  }
};

describe("impersonation", () => {
  // A session as an older version stored it.
  const staleImpersonation = async (): Promise<Session> => {
    const session = await signInOwner();
    await withDb((db) =>
      db.execute({
        sql: `UPDATE session SET "impersonatedBy" = 'removed-admin' WHERE token = ?`,
        args: [session.token.split(".")[0]!],
      }),
    );
    return session;
  };

  test("is not available", async () => {
    const owner = await signInOwner();
    const uma = await join_("uma@removed.test");
    const { userId } = await memberByEmail(uma.token, "uma@removed.test");
    const response = await send(
      "POST",
      "/api/auth/admin/impersonate-user",
      { cookie: owner.cookie },
      { userId },
    );
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("an older session is refused", async () => {
    const stale = await staleImpersonation();
    for (const headers of [bearer(stale.token), { cookie: stale.cookie }]) {
      for (const [method, path, body] of [
        ["GET", "/api/connections", undefined],
        ["POST", "/api/executions", { code: "return 1" }],
        ["GET", "/api/account/me", undefined],
        ["GET", "/api/account/members", undefined],
        ["POST", "/api/account/api-keys", { name: "x" }],
        ["GET", "/api/admin/users", undefined],
        ["POST", "/api/admin/invites", { role: "admin" }],
        ["GET", "/api/mcp-sessions/x/executions/y", undefined],
        ["GET", "/api/auth/admin/list-users", undefined],
        ["POST", "/api/auth/api-key/create", { name: "x" }],
        ["GET", "/api/auth/mcp/authorize?client_id=x&response_type=code", undefined],
      ] as const) {
        expect((await send(method, path, headers, body)).status, path).toBe(401);
      }
    }
    expect((await initialize(stale.token)).status).toBe(401);
  });

  test("older sessions end when the instance starts", async () => {
    const stale = await staleImpersonation();
    const { makeSelfHostApiHandler } = await import("./app");
    await dispose();
    const app = await makeSelfHostApiHandler();
    handler = app.handler;
    dispose = app.dispose;
    const session = await send("GET", "/api/auth/get-session", { cookie: stale.cookie });
    expect(await session.json()).toBeNull();
    // Ordinary sessions are untouched.
    expect(
      (await send("GET", "/api/connections", bearer((await signInOwner()).token))).status,
    ).toBe(200);
  });
});

test("a malformed cookie reads as signed out, not as an outage", async () => {
  const cookie = "better-auth.session_token=%E0%A4%A; other=%";
  expect((await send("GET", "/api/connections", { cookie })).status).toBe(401);
  expect((await send("GET", "/api/account/me", { cookie })).status).toBe(401);
  expect((await send("GET", "/api/mcp-sessions/x/executions/y", { cookie })).status).toBe(401);
});

test("one person never holds two memberships", async () => {
  await signInOwner();
  const dora = await join_("dora@removed.test");
  const { makeSelfHostApiHandler } = await import("./app");
  // An instance that already has a duplicate: the higher role is kept.
  await dispose();
  await withDb(async (db) => {
    await db.execute("DROP INDEX member_user_organization_unique");
    await db.execute(
      `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
       SELECT 'duplicate-row', "organizationId", "userId", 'admin', "createdAt" FROM member
       WHERE "userId" = (SELECT id FROM user WHERE email = 'dora@removed.test')`,
    );
  });
  const app = await makeSelfHostApiHandler();
  handler = app.handler;
  dispose = app.dispose;
  const rows = await withDb((db) =>
    db.execute(
      `SELECT id, role FROM member
       WHERE "userId" = (SELECT id FROM user WHERE email = 'dora@removed.test')`,
    ),
  );
  expect(rows.rows.map((row) => row.id)).toEqual(["duplicate-row"]);
  await remove((await signInOwner()).token, "dora@removed.test");
  expect((await send("GET", "/api/connections", bearer(dora.token))).status).toBe(403);
});

test("a removal ends an open MCP session; a run already in progress finishes", async () => {
  const owner = await signInOwner();
  const omar = await join_("omar@removed.test");
  const apiKey = await createApiKey(omar.token);
  const sessionId = (await initialize(apiKey)).headers.get("mcp-session-id") ?? "";
  const running = execute(
    apiKey,
    sessionId,
    "const end = Date.now() + 1500; while (Date.now() < end) await tools.search({ query: 'x' }); return 'finished';",
  ).then((response) => response.text());
  await new Promise((resolve) => setTimeout(resolve, 300));
  await remove(owner.token, "omar@removed.test");
  expect((await execute(apiKey, sessionId, "return 1")).status).toBe(403);
  expect(await running).toContain("finished");
  expect((await initialize(apiKey)).status).toBe(403);
});

test("the 101st member still gets a membership", async () => {
  await withDb((db) =>
    db.execute(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100)
       INSERT INTO user (id, name, email, "emailVerified", "createdAt", "updatedAt")
       SELECT 'filler-' || i, 'f', 'filler-' || i || '@removed.test', 0,
              '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n`,
    ),
  );
  await withDb((db) =>
    db.execute(
      `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
       SELECT id, (SELECT id FROM organization LIMIT 1), id, 'member', "createdAt"
       FROM user WHERE id LIKE 'filler-%'`,
    ),
  );
  const late = await join_("late@removed.test");
  expect((await send("GET", "/api/connections", bearer(late.token))).status).toBe(200);
  await withDb((db) => db.execute(`DELETE FROM user WHERE id LIKE 'filler-%'`));
});

test("an unreadable membership is a retryable refusal, not a grant and not a removal", async () => {
  const dana = await join_("dana@removed.test");
  const apiKey = await createApiKey(dana.token);
  const oauth = await authorizeMcp(dana.cookie);
  const db = createClient({ url: `file:${join(dataDir, "data.db")}` });
  await db.execute("ALTER TABLE member RENAME TO member_offline");
  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: the table must be restored even when an assertion fails
  try {
    for (const headers of [bearer(dana.token), { cookie: dana.cookie }, bearer(apiKey)]) {
      expect((await send("GET", "/api/connections", headers)).status).toBe(503);
    }
    expect((await initialize(apiKey)).status).toBe(503);
    expect((await initialize(oauth.access_token)).status).toBe(503);
    for (const path of [
      "/api/account/me",
      "/api/account/members",
      "/api/admin/users",
      "/api/admin/invites",
      "/api/auth/admin/list-users",
      "/api/auth/api-key/list",
    ]) {
      const response = await send("GET", path, bearer(dana.token));
      expect(response.status, path).toBe(503);
      expect(await response.text(), path).not.toMatch(/member|sql|table/i);
    }
    const approval = await send("GET", "/api/mcp-sessions/x/executions/y", { cookie: dana.cookie });
    expect(approval.status).toBe(503);
  } finally {
    await db.execute("ALTER TABLE member_offline RENAME TO member");
    db.close();
  }
  expect((await send("GET", "/api/connections", bearer(dana.token))).status).toBe(200);
});

test("the MCP userinfo endpoint resolves a live token to only sub", async () => {
  const owner = await signInOwner();
  const quinn = await join_("quinn@removed.test");
  const member = await memberByEmail(owner.token, "quinn@removed.test");
  const oauth = await authorizeMcp(quinn.cookie);

  const info = await send("GET", "/api/auth/mcp/userinfo", bearer(oauth.access_token));
  expect(info.status).toBe(200);
  const who = await json<Record<string, unknown>>(info);
  expect(who).toEqual({ sub: member.userId });
  expect(Object.keys(who)).toEqual(["sub"]);

  expect((await send("GET", "/api/auth/mcp/userinfo", bearer("not-a-token"))).status).toBe(401);
  expect((await send("GET", "/api/auth/mcp/userinfo")).status).toBe(401);

  // The old get-session route stays server-only and answers no HTTP request.
  const old = await send("GET", "/api/auth/mcp/get-session", bearer(oauth.access_token));
  expect(old.status).toBe(404);
  expect(await old.text()).not.toContain("refreshToken");

  await withDb((db) =>
    db.execute({
      sql: `UPDATE "oauthAccessToken" SET "accessTokenExpiresAt" = ? WHERE "userId" = ?`,
      args: [new Date(Date.now() - 60_000).toISOString(), member.userId],
    }),
  );
  expect((await send("GET", "/api/auth/mcp/userinfo", bearer(oauth.access_token))).status).toBe(
    401,
  );

  const live = await authorizeMcp(quinn.cookie);
  expect((await send("GET", "/api/auth/mcp/userinfo", bearer(live.access_token))).status).toBe(200);

  await remove(owner.token, "quinn@removed.test");
  expect((await send("GET", "/api/auth/mcp/userinfo", bearer(live.access_token))).status).toBe(403);
});

// Last: this removes the bootstrap admin the helpers above sign in as.
test("the admin routes require a current organization admin", async () => {
  const admin = await signInOwner();
  const adminKey = await createApiKey(admin.token);
  const olive = await join_("olive@removed.test");
  const member = await memberByEmail(admin.token, "olive@removed.test");
  const promoted = await send(
    "PATCH",
    `/api/account/members/${member.id}/role`,
    bearer(admin.token),
    { roleSlug: "owner" },
  );
  expect(promoted.status).toBe(200);
  // While a member, the global admin endpoints keep working.
  expect((await send("GET", "/api/auth/admin/list-users", bearer(admin.token))).status).toBe(200);

  // A member, but not an admin.
  const adminRow = await memberByEmail(olive.token, "admin@removed.test");
  const setRole = (roleSlug: string) =>
    send("PATCH", `/api/account/members/${adminRow.id}/role`, bearer(olive.token), { roleSlug });
  expect((await setRole("member")).status).toBe(200);
  expect((await send("GET", "/api/auth/admin/list-users", bearer(admin.token))).status).toBe(403);
  expect((await send("GET", "/api/connections", bearer(admin.token))).status).toBe(200);

  await remove(olive.token, "admin@removed.test");

  for (const headers of [
    bearer(admin.token),
    { cookie: admin.cookie },
    { "x-api-key": adminKey },
  ]) {
    expect((await send("GET", "/api/auth/admin/list-users", headers)).status).toBe(403);
    const impersonate = await send("POST", "/api/auth/admin/impersonate-user", headers, {
      userId: member.userId,
    });
    expect(impersonate.status).toBe(403);
  }
  expect((await send("GET", "/api/admin/users", bearer(olive.token))).status).toBe(200);
});
