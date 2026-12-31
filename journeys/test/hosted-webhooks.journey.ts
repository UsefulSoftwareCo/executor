import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { actAtStandIn, nextAtStandIn, seedStandIn } from "@executor-js/lab";
import { journey } from "../src/implementation/harness.ts";
import { webhookDelivery } from "../src/journeys/hosted-stand-ins.ts";
import { openSignedIn } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { configureVaultWebhooks, deployVault } from "./support/hosted-vault.ts";
import { connectVault } from "./support/oauth.ts";

journey(webhookDelivery.cloud, ({ deliveries, hosted, provider, web }) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { repos: [{ owner: "admin", name: "notes", auto_init: true }] });
    const app = yield* deployVault(hosted, provider, { webhook: true });
    yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
    yield* connectVault(web, provider);
    const registered = yield* nextAtStandIn(provider, "POST", "/repos/admin/notes/hooks");
    yield* configureVaultWebhooks(hosted, app.id, { issues: { repository: "notes" } });
    yield* registered;
    const answered = yield* deliveries.expect;
    yield* actAtStandIn(provider, "admin", {
      method: "POST",
      path: "/repos/admin/notes/issues",
      body: { title: "The roof leaks" },
    });
    const exchange = yield* answered;
    yield* web.act("open the app's tools", (page) =>
      page.goto(`${hosted.url}${appPath(hosted, app.id)}?view=tools`),
    );
    yield* web.act("run the issues tool", async (page) => {
      await page.getByRole("button", { name: "issues", exact: true }).click();
      await page.getByRole("button", { name: "Run tool" }).click();
      await page.getByRole("region", { name: "Tool result" }).waitFor();
    });
    const delivered = yield* web.checkpoint("delivered");
    expect(delivered).toContain("The roof leaks");
    expect(exchange.status).toBe(204);
  }),
);
