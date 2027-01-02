import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as GitHub from "alchemy/GitHub";
import { retain } from "alchemy/RemovalPolicy";
import { Config, Effect, Layer, Option, Redacted } from "effect";
import {
  productionSecrets,
  productionVariables,
} from "./src/infrastructure/production-settings.ts";
import { stackState } from "./src/infrastructure/state.ts";
import { productionSocialCallbackOrigin } from "./src/infrastructure/deploy-settings.ts";
import { cloudFlatAddresses } from "./src/contracts/app-ui.ts";
import {
  organizationEraseChoice,
  organizationEraseSetting,
} from "./src/contracts/organization-erase.ts";
import {
  organizationHoldChoice,
  organizationHoldSetting,
} from "./src/contracts/organization-hold.ts";
import { youTubeShareChoice, youTubeShareSetting } from "./src/contracts/youtube-share.ts";
import { BrowserOrigin, browserOriginSetting } from "./src/infrastructure/stage.ts";
import {
  type ExecutorShOwner,
  executorShSetting,
} from "./src/infrastructure/executor-sh-setting.ts";
import { missingV1WorkosKey } from "./src/infrastructure/v1-api-key-settings.ts";
import {
  firstPartyGitHubSettings,
  firstPartyGoogleSettings,
  firstPartySlackSettings,
  missingFirstPartyGitHubClient,
  partialFirstPartyGoogleClient,
  partialFirstPartySlackClient,
} from "./src/infrastructure/first-party-oauth-settings.ts";

const nonEmptySecret = (name: string) =>
  Config.Redacted(name).pipe(
    Config.option,
    Effect.map(Option.filter((value) => Redacted.value(value) !== "")),
  );

export default Alchemy.Stack(
  "executor-next-ci",
  {
    providers: Layer.mergeAll(GitHub.providers(), Cloudflare.providers()),
    state: stackState,
  },
  Effect.gen(function* () {
    const owner = yield* Config.NonEmptyString("GITHUB_OWNER");
    const name = yield* Config.NonEmptyString("GITHUB_REPOSITORY_NAME");
    const accountId = yield* Config.NonEmptyString("CLOUDFLARE_ACCOUNT_ID");
    const publicName = yield* Config.NonEmptyString("PUBLIC_GITHUB_REPOSITORY_NAME").pipe(
      Config.withDefault("executor"),
    );
    const publicBranch = yield* Config.NonEmptyString("PUBLIC_EXPORT_BRANCH").pipe(
      Config.withDefault("v2"),
    );
    const repository = yield* GitHub.Repository("Repository", {
      owner,
      name,
      description: "Executor SDK, app framework, and local product",
      visibility: "private",
      defaultBranch: "main",
      hasIssues: true,
      hasProjects: true,
      hasWiki: false,
      hasDiscussions: false,
      allowSquashMerge: true,
      allowMergeCommit: false,
      allowRebaseMerge: false,
      allowAutoMerge: false,
      deleteBranchOnMerge: true,
    }).pipe(retain());

    const target = { owner, repository: name };

    const production = "production";

    yield* GitHub.Environment("ProductionEnvironment", {
      ...target,
      name: production,
      deploymentBranchPolicy: { customBranchPolicies: ["main"] },
    }).pipe(retain());

    const deployToken = yield* Cloudflare.ApiToken.AccountApiToken("DeployToken", {
      name: `executor-next-ci-${name}`,
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: [
            "Workers Scripts Write",
            "Workers Observability Write",
            "Workers R2 Storage Write",
            "Hyperdrive Write",
            "Account Settings Read",
            "Secrets Store Write",
            "Account: SSL and Certificates Write",
          ],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
        {
          effect: "allow",
          permissionGroups: ["SSL and Certificates Write", "Workers Routes Write"],
          resources: {
            [`com.cloudflare.api.account.${accountId}`]: {
              "com.cloudflare.api.account.zone.*": "*",
            },
          },
        },
      ],
    }).pipe(retain());

    yield* GitHub.Secret("CloudflareApiToken", {
      ...target,
      name: "CLOUDFLARE_API_TOKEN",
      value: deployToken.value,
    }).pipe(retain());
    yield* GitHub.Variable("CloudflareAccountId", {
      ...target,
      name: "CLOUDFLARE_ACCOUNT_ID",
      value: accountId,
    }).pipe(retain());

    yield* Config.Redacted("PUBLIC_EXPORT_TOKEN").pipe(
      Effect.flatMap((value) =>
        GitHub.Secret("PublicExportToken", {
          ...target,
          name: "PUBLIC_EXPORT_TOKEN",
          value,
        }).pipe(retain()),
      ),
    );

    yield* Effect.forEach(productionSecrets, (secret) =>
      Config.Redacted(secret).pipe(
        Effect.flatMap((value) =>
          GitHub.Secret(`production-${secret}`, {
            ...target,
            name: secret,
            value,
            environment: production,
          }).pipe(retain()),
        ),
      ),
    );

    yield* Effect.forEach(productionVariables, (variable) =>
      Config.NonEmptyString(variable).pipe(
        Effect.flatMap((value) =>
          GitHub.Variable(`production-${variable}`, {
            ...target,
            name: variable,
            value,
            environment: production,
          }).pipe(retain()),
        ),
      ),
    );

    yield* GitHub.Variable("production-OAUTH_PROXY_PRODUCTION_URL", {
      ...target,
      name: "OAUTH_PROXY_PRODUCTION_URL",
      value: productionSocialCallbackOrigin,
      environment: production,
    }).pipe(retain());

    const browserOrigin: BrowserOrigin = yield* browserOriginSetting;
    yield* GitHub.Variable("production-CLOUD_BROWSER_ORIGIN", {
      ...target,
      name: "CLOUD_BROWSER_ORIGIN",
      value: browserOrigin,
      environment: production,
    }).pipe(retain());

    const executorSh: ExecutorShOwner = yield* executorShSetting;
    yield* GitHub.Variable("production-CLOUD_EXECUTOR_SH", {
      ...target,
      name: "CLOUD_EXECUTOR_SH",
      value: executorSh,
      environment: production,
    }).pipe(retain());

    yield* GitHub.Variable("production-EXECUTOR_FLAT_APP_ADDRESSES", {
      ...target,
      name: "EXECUTOR_FLAT_APP_ADDRESSES",
      value: (yield* cloudFlatAddresses) ? "on" : "off",
      environment: production,
    }).pipe(retain());

    yield* GitHub.Variable(`production-${organizationHoldSetting}`, {
      ...target,
      name: organizationHoldSetting,
      value: yield* organizationHoldChoice,
      environment: production,
    }).pipe(retain());

    yield* GitHub.Variable(`production-${organizationEraseSetting}`, {
      ...target,
      name: organizationEraseSetting,
      value: yield* organizationEraseChoice,
      environment: production,
    }).pipe(retain());

    yield* GitHub.Variable(`production-${youTubeShareSetting}`, {
      ...target,
      name: youTubeShareSetting,
      value: yield* youTubeShareChoice,
      environment: production,
    }).pipe(retain());

    const v1Key = yield* Config.Redacted("V1_WORKOS_API_KEY").pipe(
      Config.option,
      Effect.map(Option.filter((value) => Redacted.value(value) !== "")),
    );
    if (Option.isNone(v1Key)) return yield* Effect.die(new Error(missingV1WorkosKey));
    yield* GitHub.Secret("production-V1_WORKOS_API_KEY", {
      ...target,
      name: "V1_WORKOS_API_KEY",
      value: v1Key.value,
      environment: production,
    }).pipe(retain());

    const credentials = (names: { readonly clientId: string; readonly clientSecret: string }) =>
      Effect.all([nonEmptySecret(names.clientId), nonEmptySecret(names.clientSecret)]);
    const [githubId, githubSecret] = yield* credentials(firstPartyGitHubSettings);
    if (Option.isNone(githubId) || Option.isNone(githubSecret))
      return yield* Effect.die(new Error(missingFirstPartyGitHubClient));
    const [googleId, googleSecret] = yield* credentials(firstPartyGoogleSettings);
    if (Option.isSome(googleId) !== Option.isSome(googleSecret))
      return yield* Effect.die(new Error(partialFirstPartyGoogleClient));
    const [slackId, slackSecret] = yield* credentials(firstPartySlackSettings);
    if (Option.isSome(slackId) !== Option.isSome(slackSecret))
      return yield* Effect.die(new Error(partialFirstPartySlackClient));
    const firstPartySecrets = [
      [firstPartyGitHubSettings.clientId, githubId.value],
      [firstPartyGitHubSettings.clientSecret, githubSecret.value],
      ...(Option.isSome(googleId) && Option.isSome(googleSecret)
        ? ([
            [firstPartyGoogleSettings.clientId, googleId.value],
            [firstPartyGoogleSettings.clientSecret, googleSecret.value],
          ] as const)
        : []),
      ...(Option.isSome(slackId) && Option.isSome(slackSecret)
        ? ([
            [firstPartySlackSettings.clientId, slackId.value],
            [firstPartySlackSettings.clientSecret, slackSecret.value],
          ] as const)
        : []),
    ] as const;
    yield* Effect.forEach(firstPartySecrets, ([secret, value]) =>
      GitHub.Secret(`production-${secret}`, {
        ...target,
        name: secret,
        value,
        environment: production,
      }).pipe(retain()),
    );

    const publicRuleset = yield* GitHub.Ruleset("PublicExport", {
      owner,
      repository: publicName,
      name: `export-${publicBranch}`,
      enforcement: "active",
      target: "branch",
      conditions: { include: [`refs/heads/${publicBranch}`] },
      rules: { deletion: true, nonFastForward: true },
    }).pipe(retain());

    return {
      repository: `${owner}/${name}`,
      publicRepository: `${owner}/${publicName}`,
      publicBranch,
      publicRulesetId: publicRuleset.rulesetId,
      repositoryId: repository.repoId,
      environments: [production],
      deployTokenId: deployToken.tokenId,
    };
  }),
);
