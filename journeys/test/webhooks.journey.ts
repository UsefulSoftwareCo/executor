import { expect } from "@effect/vitest";
import { actAtStandIn } from "@executor-js/lab";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { delivery, invalid, retry, subscribe } from "../src/journeys/webhooks.ts";
import { addVault } from "./support/vault.ts";
import {
  reloadWebhooks,
  saveConfiguration,
  settledState,
  vaultWithWebhook,
} from "./support/webhooks.ts";

const watching = '{"issues":{"repository":"notes"}}';

journey(subscribe, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider, { webhook: true });
    yield* web.signIn(yield* local.signInLink);
    yield* vaultWithWebhook(web, local, provider);
    yield* web.checkpoint("none");
    yield* saveConfiguration(web, watching, settledState);
    yield* web.checkpoint("listed");
    yield* reloadWebhooks(web, { expand: true });
    const reloaded = yield* web.checkpoint("reloaded");
    expect(reloaded).toContain("repository");
  }),
);

journey(invalid, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider, { webhook: true });
    yield* web.signIn(yield* local.signInLink);
    yield* vaultWithWebhook(web, local, provider);
    yield* saveConfiguration(web, '["notes"]', (page) =>
      page.getByRole("alert").or(page.getByText("Enter a JSON object")).first().waitFor(),
    );
    yield* web.checkpoint("refused");
    yield* reloadWebhooks(web, { expand: false });
    const kept = yield* web.checkpoint("kept");
    expect(kept).not.toContain("notes");
  }),
);

journey(delivery, ({ cli, deliveries, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider, { webhook: true });
    yield* web.signIn(yield* local.signInLink);
    yield* vaultWithWebhook(web, local, provider);
    yield* saveConfiguration(web, watching, settledState);
    const answered = yield* deliveries.expect;
    yield* actAtStandIn(provider, "admin", {
      method: "POST",
      path: "/repos/admin/notes/issues",
      body: { title: "The roof leaks" },
    });
    const exchange = yield* answered;
    yield* web.act("run the issues tool", async (page) => {
      await page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click();
      await page.getByRole("button", { name: "issues", exact: true }).click();
      await page.getByRole("button", { name: "Run tool" }).click();
      await page.getByRole("region", { name: "Tool result" }).waitFor();
    });
    const delivered = yield* web.checkpoint("delivered");
    expect(delivered).toContain("The roof leaks");
    expect(exchange.status).toBe(204);
  }),
);

journey(retry, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider, { webhook: true });
    yield* web.signIn(yield* local.signInLink);
    yield* vaultWithWebhook(web, local, provider);
    yield* saveConfiguration(web, '{"issues":{"repository":"garden"}}', settledState);
    yield* web.checkpoint("failed");
    yield* actAtStandIn(provider, "admin", {
      method: "POST",
      path: "/user/repos",
      body: { name: "garden" },
    });
    yield* web.act("retry the webhook", async (page) => {
      await page.getByRole("button", { name: "Retry webhook" }).click();
      await page
        .getByText("active", { exact: true })
        .or(page.getByRole("alert").filter({ hasNotText: "Registration failed." }))
        .first()
        .waitFor();
    });
    yield* web.checkpoint("active");
  }),
);
