import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as GitHub from "alchemy/GitHub";
import { retain } from "alchemy/RemovalPolicy";
import { Config, Effect, Layer, Option } from "effect";
import { publishReviewersSetting, releaseEnvironments } from "../../../ci/src/contracts/release.ts";
import { stackState } from "./src/infrastructure/state.ts";

export default Alchemy.Stack(
  "executor-next-releases",
  {
    providers: Layer.mergeAll(GitHub.providers(), Cloudflare.providers()),
    state: stackState,
  },
  Effect.gen(function* () {
    const owner = "UsefulSoftwareCo";
    const repository = "executor-next";
    const reviewers = yield* Config.String(publishReviewersSetting).pipe(
      Config.option,
      Effect.map((value) =>
        Option.getOrElse(value, () => "")
          .split(",")
          .map((login) => login.trim())
          .filter((login) => login !== ""),
      ),
    );
    for (const environment of Object.values(releaseEnvironments)) {
      const created = yield* GitHub.Environment(`${environment.name}-environment`, {
        owner,
        repository,
        name: environment.name,
        deploymentBranchPolicy: { customBranchPolicies: [...environment.branches] },
        ...(environment.name === releaseEnvironments.publish.name && reviewers.length > 0
          ? { reviewers: { users: reviewers } }
          : {}),
      }).pipe(retain());
      yield* Effect.forEach(environment.secrets, (secret) =>
        Config.Redacted(secret).pipe(
          Effect.flatMap((value) =>
            GitHub.Secret(`${environment.name}-${secret}`, {
              owner,
              repository,
              environment: created,
              name: secret,
              value,
            }).pipe(retain()),
          ),
        ),
      );
    }
    return {
      repository: `${owner}/${repository}`,
      environments: Object.fromEntries(
        Object.values(releaseEnvironments).map((environment) => [
          environment.name,
          environment.secrets,
        ]),
      ),
    };
  }),
);
