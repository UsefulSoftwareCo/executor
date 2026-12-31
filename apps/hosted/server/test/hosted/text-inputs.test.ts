import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedAppTestHost, hostedTestHost, tests } from "@executor-js/lab";
import { Effect, Redacted } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./text-inputs.verifies.ts";

const nul = "a\0b";
const encoded = "a%00b";
type Method = "post" | "patch" | "delete";

const labelled = (version: string) =>
  [
    {
      path: "index.ts",
      content: `
  import { defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
  const desk = defineProvider({
    name: "Desk",
    hosts: ["desk.invalid"],
    auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
    health: async () => {},
  });
  const status = query({ input: object({}) }, async () => ({ ready: true }));
  export default defineApp(
    { user: { accounts: { service: desk } } },
    async () => ({ tools: router({ status }) }),
  );
  `,
    },
    {
      path: "package.json",
      content: JSON.stringify({ name: "labels", type: "module", dependencies: { apps: version } }),
    },
  ] as const;

const hosted = Effect.gen(function* () {
  const host = yield* hostedTestHost;
  const client = yield* host.http();
  const organization = OrganizationId.make(host.organization.id);
  const prefix = `/api/organizations/${organization}`;
  const send = (method: Method, path: string, body: unknown) =>
    client.execute(Request.bodyJsonUnsafe(Request[method](path), body));
  const get = (path: string) => client.execute(Request.get(path));
  const refused = (
    request: Request.HttpClientRequest,
    part: "body" | "path" | "query",
    field: string,
  ) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      const what = `${request.method} ${request.url} ${field}`;
      expect(response.status, what).toBe(400);
      expect(yield* response.json, what).toMatchObject({
        _tag: "RequestInvalid",
        part,
        issues: [{ path: field, expected: "Expected text without NUL characters" }],
      });
    });
  const refusedBody = (method: Method, path: string, body: unknown, field: string) =>
    refused(Request.bodyJsonUnsafe(Request[method](path), body), "body", field);
  return { host, organization, prefix, get, send, refused, refusedBody };
});

tests(declarations, {
  groups: () =>
    Effect.gen(function* () {
      const { host, organization, prefix, refused, refusedBody } = yield* hosted;
      const api = yield* host.api(HostedApi);
      const params = { organization };
      const groups = `${prefix}/groups`;
      const saved = yield* api.groups.create({
        params,
        payload: { name: "a\\u0000b", description: "", memberIds: [] },
      });
      expect(saved.name).toBe("a\\u0000b");
      const before = (yield* api.groups.list({ params })).groups;
      const valid = { name: "Support", description: "", memberIds: [] };
      yield* refusedBody("post", groups, { ...valid, name: nul }, "$.name");
      yield* refusedBody("post", groups, { ...valid, description: nul }, "$.description");
      yield* refusedBody("post", groups, { ...valid, memberIds: [nul] }, "$.memberIds[0]");
      const edit = { ...valid, revision: saved.revision };
      yield* refusedBody("patch", `${groups}/${saved.id}`, { ...edit, name: nul }, "$.name");
      yield* refusedBody(
        "patch",
        `${groups}/${saved.id}`,
        { ...edit, revision: nul },
        "$.revision",
      );
      yield* refused(Request.get(`${groups}/${encoded}`), "path", "$.group");
      yield* refused(
        Request.bodyJsonUnsafe(Request.delete(`${groups}/${encoded}`), { revision: "r" }),
        "path",
        "$.group",
      );
      expect((yield* api.groups.list({ params })).groups).toEqual(before);
    }),
  "saved-text": () =>
    Effect.gen(function* () {
      const { host, organization, prefix, get, send, refused, refusedBody } = yield* hosted;
      const api = yield* host.api(HostedApi);
      const params = { organization };
      const connections = `${prefix}/mcp-connections`;
      const app = `${prefix}/apps/app_missing`;
      const files = [{ path: "index.ts", content: "export default 1;" }];
      yield* refusedBody("post", connections, { id: "nul", name: nul, apps: [] }, "$.name");
      expect(yield* api.mcpConnections.list({ params })).toEqual([]);
      yield* refusedBody("post", `${prefix}/apps/deploy`, { name: nul, files }, "$.name");
      yield* refusedBody("patch", `${prefix}/accounts/acc_missing`, { label: nul }, "$.label");
      yield* refusedBody(
        "patch",
        `${prefix}/accounts/acc_missing`,
        { description: nul },
        "$.description",
      );
      yield* refusedBody(
        "patch",
        `${app}/access`,
        { audience: { kind: "private" }, revision: nul },
        "$.revision",
      );
      yield* refused(Request.get(`${prefix}/apps/app_${encoded}`), "path", "$.app");
      for (const account of ["acc_missing", `acc_${encoded}`]) {
        const response = yield* get(`${prefix}/accounts/${account}`);
        expect(response.status, account).toBe(403);
        expect(yield* response.json, account).toMatchObject({ _tag: "OrganizationForbidden" });
      }
      yield* refused(Request.post(`${prefix}/mcp-agents/${encoded}/revoke`), "path", "$.agent");
      yield* refused(
        Request.bodyJsonUnsafe(Request.put(`${app}/accounts/user/${encoded}/acc_missing`), {}),
        "path",
        "$.requirement",
      );
      const runs = `${app}/workflow-runs`;
      yield* refusedBody("post", runs, { workflow: nul, input: null }, "$.workflow");
      yield* refusedBody("post", runs, { workflow: "w", input: null, key: nul }, "$.key");
      yield* refused(Request.get(`${runs}?workflow=${encoded}`), "query", "$.workflow");
      yield* refused(Request.get(`${runs}?key=${encoded}`), "query", "$.key");
      const bearer = yield* host.http({ credential: "none" });
      const unnamed = yield* bearer.execute(
        Request.get(`${prefix}/apps/app_${encoded}`).pipe(
          Request.bearerToken(Redacted.value(host.administratorCredential)),
        ),
      );
      expect(unnamed.status).toBe(400);
      expect(yield* unnamed.json).toMatchObject({ part: "path", issues: [{ path: "$.app" }] });
      const organizationId = organization;
      for (const [path, body] of [
        ["/api/auth/api-key/create", { name: nul }],
        ["/api/auth/api-key/delete", { keyId: nul }],
        ["/api/auth/update-user", { name: nul }],
        ["/api/auth/organization/update", { organizationId, data: { name: nul } }],
        ["/api/auth/organization/remove-member", { organizationId, memberIdOrEmail: nul }],
      ] as const) {
        const response = yield* send("post", path, body);
        expect(response.status, path).toBe(400);
        expect(yield* response.json, path).toMatchObject({
          code: "INVALID_TEXT",
          message: "Expected text without NUL characters.",
        });
      }
      const created = yield* send("post", "/api/auth/organization/create", {
        name: nul,
        slug: "text-inputs",
        keepCurrentActiveOrganization: true,
      });
      expect(created.status).toBe(host.product === "cloud" ? 400 : 403);
      expect(yield* created.json).toMatchObject(
        host.product === "cloud"
          ? { code: "INVALID_TEXT" }
          : { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION" },
      );
      for (const path of [
        `/api/auth/api-key/get?id=${encoded}`,
        `/api/auth/api-key/list?organizationId=${encoded}`,
        `/api/auth/organization/list-members?organizationId=${organization}&filterField=userId&filterValue=${encoded}`,
      ]) {
        const response = yield* get(path);
        expect(response.status, path).toBe(400);
        expect(yield* response.json, path).toMatchObject({ code: "INVALID_TEXT" });
      }
      const elsewhere = yield* send("post", "/api/auth/api-key/create", {
        name: "Key",
        metadata: { organization: nul },
      });
      expect(elsewhere.status).toBe(400);
      expect(yield* elsewhere.json).toMatchObject({
        message: "$.metadata.organization: Expected text without NUL characters",
      });
      const renamed = yield* send(
        "post",
        `/api/auth/update-user?name=${encoded}&image=${encoded}`,
        {
          name: "Renamed",
        },
      );
      expect(renamed.status).toBe(200);
      const unused = yield* send("post", "/api/auth/api-key/delete", {
        keyId: "missing",
        note: nul,
      });
      expect(unused.status).toBe(404);
    }),
  "account-labels": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const params = { organization: OrganizationId.make(host.organization.id) };
      const release = yield* api.framework.release({ params });
      const saved = yield* api.appManagement.create({
        params,
        payload: { name: "Labels", files: labelled(release.version) },
      });
      const app = { ...params, app: saved.id };
      const { revision } = yield* api.appManagement.source({ params: app });
      yield* api.appManagement.deploy({ params: app, payload: { commit: revision.commit } });
      for (const unknown of [nul, "unknown"]) {
        const unlinked = yield* Effect.flip(
          api.appAccounts.userGet({ params: { ...app, requirement: unknown } }),
        );
        expect(unlinked).toMatchObject({ _tag: "RequirementMismatch", reason: "requirement" });
      }
      const requirement = { ...app, requirement: "service" };
      const payload = { method: "token", fields: Redacted.make({ token: "saved-token" }) };
      const added = yield* api.appAccounts.userConnect({ params: requirement, payload: {} });
      const first = { ...params, connection: added.id };
      const refused = yield* Effect.flip(
        api.accounts.submit({ params: first, payload: { ...payload, label: nul } }),
      );
      expect(refused).toMatchObject({ _tag: "RequestInvalid", issues: [{ path: "$.label" }] });
      const account = yield* api.accounts.submit({
        params: first,
        payload: { ...payload, label: "Desk" },
      });
      const again = yield* api.appAccounts.userConnect({
        params: requirement,
        payload: { account: account.id },
      });
      const reconnected = yield* api.accounts.submit({
        params: { ...params, connection: again.id },
        payload: { ...payload, label: nul },
      });
      expect(reconnected).toMatchObject({ id: account.id, label: "Desk" });
    }),
});
