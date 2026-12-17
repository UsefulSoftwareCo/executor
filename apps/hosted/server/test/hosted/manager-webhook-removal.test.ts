import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import declarations from "./manager-webhook-removal.verifies.ts";

const webhookAppSource = `import { array, defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const service = defineProvider({
  name: "Hook service",
  auth: {
    token: secrets({
      label: "Service token",
      fields: object({ token: string({ description: "Token" }) }),
    }),
  },
  health: async () => {},
});

const requirements = { user: { accounts: { hooks: service } } };

const pushes = {
  account: { user: "hooks" },
  config: object({ repository: string({ description: "Repository" }) }),
  state: object({ events: array(string({ description: "Event" })) }),
  setup: {
    instructions: "Add the callback URL and signing secret at the service.",
    signingSecret: "executor",
  },
  async handle(_ctx, { request }) {
    await request.arrayBuffer();
    return new Response("ok");
  },
};

const status = query({ description: "Status", input: object({}) }, async () => ({ running: true }));

export default defineApp(requirements, async () => ({
  tools: router({ status }),
  webhooks: { pushes },
}));
`;

tests(declarations, {
  "clears-member-manual-webhook": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const manager = yield* host.api(HostedApi);
      const memberHost = yield* host.member;
      const member = yield* memberHost.api(HostedApi);
      const organization = Schema.decodeUnknownSync(OrganizationId)(host.organization.id);

      const release = yield* manager.framework.release({ params: { organization } });
      const manifest = JSON.stringify({
        name: "member-hooks",
        type: "module",
        dependencies: { apps: release.version },
      });
      const deployed = yield* manager.apps.deploy({
        params: { organization },
        payload: {
          name: "Member Hooks",
          files: [
            { path: "index.ts", content: webhookAppSource },
            { path: "package.json", content: manifest },
          ],
        },
      });
      const app = deployed.id;

      const access = yield* manager.resourceAccess.app({ params: { organization, app } });
      yield* manager.resourceAccess.shareApp({
        params: { organization, app },
        payload: { audience: { kind: "everyone" }, revision: access.revision },
      });

      const connection = yield* member.appAccounts.userConnect({
        params: { organization, app, requirement: "hooks" },
        payload: {},
      });
      const account = yield* member.accounts.submit({
        params: { organization, connection: connection.id },
        payload: {
          method: "token",
          label: "Member token",
          fields: Redacted.make({ token: "tok_member" }),
        },
      });

      const created = yield* member.webhooks.create({
        params: { organization, app },
        payload: {
          key: "setup-member-hook",
          name: "pushes",
          sourceAccount: account.id,
          config: { repository: "example/repo" },
        },
      });
      expect(created.status).toBe("setup-required");
      const subscription = created.id;

      const listed = yield* manager.webhooks.list({ params: { organization, app } });
      expect(listed.map((item) => item.id)).toContain(subscription);

      const setupLinkError = yield* Effect.flip(
        manager.webhooks.setupLink({ params: { organization, app, subscription } }),
      );
      expect(setupLinkError._tag).toBe("OrganizationForbidden");

      const setupReadError = yield* Effect.flip(
        manager.webhookSetup.read({ params: { organization, app, subscription } }),
      );
      expect(setupReadError._tag).toBe("OrganizationForbidden");

      const memberSetupView = yield* member.webhookSetup.read({
        params: { organization, app, subscription },
      });
      expect(memberSetupView.step).toBe("configure");
      if (memberSetupView.step !== "configure") return;

      const completeError = yield* Effect.flip(
        manager.webhookSetup.complete({
          params: { organization, app, subscription },
          payload: {
            revision: memberSetupView.revision,
            state: Redacted.make({ events: ["push"] }),
          },
        }),
      );
      expect(completeError._tag).toBe("OrganizationForbidden");

      const completed = yield* member.webhookSetup.complete({
        params: { organization, app, subscription },
        payload: {
          revision: memberSetupView.revision,
          state: Redacted.make({ events: ["push"] }),
        },
      });
      expect(completed.status).toBe("active");

      const blocked = yield* Effect.flip(manager.apps.remove({ params: { organization, app } }));
      expect(blocked._tag).toBe("AppWebhooksActive");

      const disabled = yield* manager.webhooks.remove({
        params: { organization, app, subscription },
      });
      expect(disabled.status).toBe("disabled");

      const removalLink = yield* manager.webhooks.setupLink({
        params: { organization, app, subscription },
      });
      expect(removalLink.url).toContain(`/webhooks/${app}/${subscription}`);

      const removalView = yield* manager.webhookSetup.read({
        params: { organization, app, subscription },
      });
      expect(removalView.step).toBe("remove");
      expect(removalView.subscription.status).toBe("disabled");

      const stopped = yield* manager.webhookSetup.confirmRemoval({
        params: { organization, app, subscription },
      });
      expect(stopped.status).toBe("stopped");

      yield* manager.apps.remove({ params: { organization, app } });
    }),
});
