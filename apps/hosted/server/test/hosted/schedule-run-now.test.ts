import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedAppTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./schedule-run-now.verifies.ts";

const source = (
  moved: "appInterval" | "userInterval",
) => `import { appInterval, defineApp, mutation, object, router, userInterval } from "apps";

const tick = mutation({ description: "Count a tick", input: object({}) }, async () => ({ ticked: true }));

export default defineApp({}, {
  tools: router({ tick }),
  schedules: {
    shared: appInterval({ minutes: 60 }, tick, {}),
    personal: userInterval({ minutes: 60 }, tick, {}),
    moved: ${moved}({ minutes: 60 }, tick, {}),
  },
});
`;

tests(declarations, {
  "runs-app-schedule-by-name": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const manifest = {
        path: "package.json",
        content: JSON.stringify({
          name: "ticker",
          type: "module",
          dependencies: { apps: release.version },
        }),
      };
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Ticker",
          files: [{ path: "index.ts", content: source("userInterval") }, manifest],
        },
      });
      const params = { organization, app: app.id };
      const workspace = yield* api.appManagement.source({ params });
      yield* api.appManagement.deploy({
        params,
        payload: { commit: workspace.revision.commit },
      });
      const owner = yield* host.http();
      const run = (name: string) =>
        HttpClientRequest.post(
          `/api/organizations/${organization}/apps/${app.id}/schedules/${name}/run`,
        );

      expect((yield* owner.execute(run("shared"))).status).toBe(404);
      const shared = yield* api.schedules.configure({
        params: { ...params, name: "shared" },
        payload: { enabled: true, scope: "app" },
      });
      expect(shared.actor).toBeNull();
      const personal = yield* api.schedules.configure({
        params: { ...params, name: "personal" },
        payload: { enabled: true },
      });
      expect(personal.actor).not.toBeNull();

      for (const saved of [shared, personal]) {
        const response = yield* owner.execute(run(saved.name));
        expect(response.status, saved.name).toBe(200);
        expect(yield* response.json, saved.name).toMatchObject({
          id: saved.id,
          name: saved.name,
          actor: saved.actor,
        });
        const [ran] = (yield* api.schedules.list({ params })).filter(
          (item) => item.id === saved.id,
        );
        expect(ran?.revision, saved.name).not.toBe(saved.revision);
      }

      const moved = { ...params, name: "moved" };
      yield* api.schedules.configure({ params: moved, payload: { enabled: true } });
      yield* api.schedules.configure({ params: moved, payload: { enabled: false } });
      expect((yield* owner.execute(run("moved"))).status).toBe(409);
      const next = yield* api.appManagement.commit({
        params,
        payload: {
          expected: workspace.revision.commit,
          message: "Run moved for the whole app",
          files: [{ path: "index.ts", content: source("appInterval") }, manifest],
        },
      });
      yield* api.appManagement.deploy({ params, payload: { commit: next.revision.commit } });
      const movedToApp = yield* api.schedules.configure({
        params: moved,
        payload: { enabled: true, scope: "app" },
      });
      const movedRun = yield* owner.execute(run("moved"));
      expect(movedRun.status).toBe(200);
      expect(yield* movedRun.json).toMatchObject({ id: movedToApp.id, actor: null });

      const access = yield* api.resourceAccess.app({ params });
      yield* api.resourceAccess.shareApp({
        params,
        payload: { audience: { kind: "everyone" }, revision: access.revision },
      });
      const joined = yield* host.member;
      const member = yield* joined.http();
      expect((yield* member.execute(run("personal"))).status).toBe(404);
      const own = yield* (yield* joined.api(HostedApi)).schedules.configure({
        params: { ...params, name: "personal" },
        payload: { enabled: true },
      });
      expect(own.id).not.toBe(personal.id);
      const ownRun = yield* member.execute(run("personal"));
      expect(ownRun.status).toBe(200);
      expect(yield* ownRun.json).toMatchObject({ id: own.id, actor: own.actor });
      expect((yield* member.execute(run("shared"))).status).toBe(403);
    }),
});
