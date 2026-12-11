import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as GitHub from "alchemy/GitHub";
import { retain } from "alchemy/RemovalPolicy";
import { Config, Effect, Layer } from "effect";
import { stackState } from "./src/infrastructure/state.ts";

const requiredStatusChecks = ["gate"] as const;

const gitHubActionsAppId = 15368;

export default Alchemy.Stack(
  "executor-next-github-ruleset",
  {
    providers: Layer.mergeAll(GitHub.providers(), Cloudflare.providers()),
    state: stackState,
  },
  Effect.gen(function* () {
    const owner = yield* Config.NonEmptyString("GITHUB_OWNER");
    const repository = yield* Config.NonEmptyString("GITHUB_REPOSITORY_NAME");
    const enforcement = yield* Config.Literals(
      ["evaluate", "active", "disabled"],
      "CI_RULESET_ENFORCEMENT",
    ).pipe(Config.withDefault("active" as const));

    const ruleset = yield* GitHub.Ruleset("Main", {
      owner,
      repository,
      name: "main",
      enforcement,
      target: "branch",
      conditions: { include: ["refs/heads/main"] },
      rules: {
        deletion: true,
        nonFastForward: true,
        requiredStatusChecks: {
          checks: requiredStatusChecks.map((context) => ({
            context,
            integrationId: gitHubActionsAppId,
          })),
          strictRequiredStatusChecksPolicy: false,
        },
        pullRequest: { requiredApprovingReviewCount: 0 },
      },
    }).pipe(retain());

    return {
      repository: `${owner}/${repository}`,
      rulesetId: ruleset.rulesetId,
      enforcement,
      requiredStatusChecks,
    };
  }),
);
