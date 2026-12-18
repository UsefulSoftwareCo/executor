import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Effect } from "effect";
import { Cookies, HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./viewer.verifies.ts";

const forViewer = (client: HttpClient.HttpClient, viewer: string) =>
  client.pipe(HttpClient.mapRequest(HttpClientRequest.setHeader("x-executor-viewer", viewer)));

const post = (path: string, body: unknown) =>
  HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body));

tests(declarations, {
  "saved-sessions": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const owner = yield* (yield* host.api(HostedApi)).viewer.get();
      const browser = yield* host.http();
      const login = yield* host.http({ credential: "none" });
      const added = yield* browser.execute(post("/api/auth/device-accounts/add", {}));
      expect(added.status).toBe(200);
      const saved = login.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.setHeader("cookie", Cookies.toCookieHeader(added.cookies)),
        ),
      );
      const list = HttpClientRequest.get("/api/auth/device-accounts/list");
      const choices = yield* (yield* saved.execute(list)).json;
      expect(choices).toEqual([
        {
          id: owner.userId,
          email: expect.stringMatching(/@example\.com$/u),
          name: owner.name,
          image: null,
        },
      ]);
      const select = post("/api/auth/device-accounts/switch", { userId: owner.userId });
      expect((yield* saved.execute(select)).status).toBe(200);
      const signOut = post("/api/auth/sign-out", {}).pipe(
        HttpClientRequest.setHeader("x-executor-sign-out-all", "1"),
      );
      expect((yield* saved.execute(signOut)).status).toBe(200);
      expect(yield* (yield* saved.execute(list)).json).toEqual([]);
      expect((yield* saved.execute(select)).status).toBe(401);
      expect((yield* browser.execute(HttpClientRequest.get("/api/viewer"))).status).toBe(401);
    }),
  "stale-tab": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const member = yield* (yield* host.member).api(HostedApi);
      const owner = yield* api.viewer.get();
      const first = yield* member.viewer.get();
      expect(first.userId).not.toBe(owner.userId);

      const browser = yield* host.http();
      const stale = forViewer(browser, first.userId);
      const current = forViewer(browser, owner.userId);
      const groups = `/api/organizations/${host.organization.id}/groups`;
      const create = post(groups, { name: "New group", description: "", memberIds: [] });
      const batch = post("/api/dashboard/batch", {
        reads: [{ id: 0, group: "viewer", endpoint: "get", params: {}, query: {} }],
      });
      for (const request of [HttpClientRequest.get("/api/viewer"), create, batch]) {
        const response = yield* stale.execute(request);
        expect(response.status, request.url).toBe(401);
        expect(response.headers["x-executor-viewer-changed"], request.url).toBe("1");
      }

      const rename = post("/api/auth/update-user", { name: "New name" });
      for (const request of [
        rename,
        post("/api/auth/sign-out", {}),
        post("/api/auth/device-accounts/add", {}),
        post("/api/auth/oauth2/consent", { accept: true, oauth_query: "client_id=test" }),
        post("/api/auth/device/decide", { accept: true, user_code: "BCDF-GHJK" }),
      ]) {
        const response = yield* stale.execute(request);
        expect(response.status, request.url).toBe(403);
        expect(response.headers["x-executor-viewer-changed"], request.url).toBe("1");
        expect(yield* response.json, request.url).toMatchObject({ code: "VIEWER_CHANGED" });
      }

      expect(yield* api.viewer.get()).toEqual(owner);
      const params = { organization: OrganizationId.make(host.organization.id) };
      expect((yield* api.groups.list({ params })).groups).toEqual([]);
      expect((yield* current.execute(create)).status).toBe(200);
      expect((yield* current.execute(rename)).status).toBe(200);
      expect(yield* api.viewer.get()).toMatchObject({ userId: owner.userId, name: "New name" });
      expect((yield* api.groups.list({ params })).groups.map(({ name }) => name)).toEqual([
        "New group",
      ]);
    }),
});
