import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { seedStandIn, type StandIn } from "@executor-js/lab";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { invalid } from "../src/journeys/hosted-webhook-config.ts";
import { openSignedIn } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { deployVault } from "./support/hosted-vault.ts";
import { connectVault } from "./support/oauth.ts";
import { configuration, saveConfiguration } from "./support/webhooks.ts";

type Web = Parameters<typeof openSignedIn>[0] &
  Parameters<typeof connectVault>[0] & { readonly settled: Effect.Effect<void, unknown> };

const openConfiguration = (web: Web) =>
  web.act("open the webhook configuration if it is collapsed", async (page) => {
    const collapsed = page
      .locator("details:not([open])")
      .filter({ has: page.getByText(configuration, { exact: true }) });
    if ((await collapsed.count()) > 0) await collapsed.locator("summary").click();
    await page.getByRole("textbox", { name: configuration }).waitFor();
  });

const vaultWebhooks = (web: Web, hosted: HostedPerson, provider: StandIn) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { repos: [{ owner: "admin", name: "notes", auto_init: true }] });
    const app = yield* deployVault(hosted, provider, { webhook: true });
    yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
    yield* connectVault(web, provider);
    yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=webhooks`);
    yield* web.act("see the Webhooks tab", (page) =>
      page.getByText(configuration).first().waitFor(),
    );
    yield* web.settled;
    yield* openConfiguration(web);
  });

const reloadAndOpen = (web: Web) =>
  Effect.gen(function* () {
    yield* web.act("reload the Webhooks tab", async (page) => {
      await page.reload();
      await page.getByText(configuration).first().waitFor();
    });
    yield* web.settled;
    yield* openConfiguration(web);
  });

journey(invalid, ({ hosted, provider, web }) =>
  Effect.gen(function* () {
    yield* vaultWebhooks(web, hosted, provider);
    yield* saveConfiguration(web, '["notes"]', (page) =>
      page.getByRole("alert").or(page.getByText("Enter a JSON object")).first().waitFor(),
    );
    yield* web.checkpoint("refused");
    yield* reloadAndOpen(web);
    const kept = yield* web.checkpoint("kept");
    expect(kept).not.toContain("notes");
  }),
);
