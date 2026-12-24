import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AccountId, AppId, OwnerId, type WebhookSourceSummary } from "@executor-js/sdk";
import { Effect } from "effect";
import { titledSources } from "../src/implementation/dashboard/webhook-titles.ts";
import declarations from "./webhook-titles.verifies.ts";

const source = (id: string, label: string, providerName: string): WebhookSourceSummary => ({
  id,
  label,
  providerName,
  account: AccountId.make(id),
  app: AppId.make("app_hooks"),
  owner: OwnerId.make("owner"),
  actor: null,
  createdAt: new Date(0),
  revision: 1,
  config: {},
  status: "needs-setup",
  failure: "configuration",
  reconciledVersion: null,
});

tests(declarations, {
  "distinguishes-accounts": property(
    {},
    () =>
      Effect.sync(() => {
        const first = source("acc_default_first", "Default", "Discord");
        const other = source("acc_other", "Default", "Slack");
        const last = source("acc_default_last", "Default", "Discord");
        const unnamed = source("acc_unnamed", "", "Signals");
        const same = source("acc_same", "Vault", "Vault");
        const sources = [first, other, last, unnamed, same];
        const expected = [
          {
            source: first,
            title: "Webhook configuration for Default (Discord) · acc_default_first",
          },
          { source: other, title: "Webhook configuration for Default (Slack)" },
          { source: last, title: "Webhook configuration for Default (Discord) · acc_default_last" },
          { source: unnamed, title: "Webhook configuration for Unnamed account (Signals)" },
          { source: same, title: "Webhook configuration for Vault" },
        ];
        const { providerName: _, ...older } = first;
        expect(titledSources([older, { ...older, account: last.account }])).toEqual([
          { source: older, title: "Webhook configuration for Default · acc_default_first" },
          {
            source: { ...older, account: last.account },
            title: "Webhook configuration for Default · acc_default_last",
          },
        ]);
        const team = source("acc_team", "Work Team", "Discord");
        const spaced = source("acc_spaced", "Work  Team", "Discord");
        expect(titledSources([team, spaced])).toEqual([
          { source: team, title: "Webhook configuration for Work Team (Discord) · acc_team" },
          { source: spaced, title: "Webhook configuration for Work Team (Discord) · acc_spaced" },
        ]);
        expect(titledSources(sources)).toEqual(expected);
        expect(titledSources(sources.toReversed())).toEqual(expected.toReversed());
        expect(titledSources([first, other])).toEqual([
          { source: first, title: "Webhook configuration for Default (Discord)" },
          { source: other, title: "Webhook configuration for Default (Slack)" },
        ]);
      }),
    { runs: 1 },
  ),
});
