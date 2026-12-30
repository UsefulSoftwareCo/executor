import { Accounts, McpServer } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub }, app: {} });

// #region failures
// An agent receives a declared failure's fields only when the failure is not an Error: Effect's
// McpServer sends an Error that has a message as that message alone. Declare it as a tagged
// struct, and map the account's NotLinked onto it.
export const LinkGitHub = Schema.TaggedStruct("NotLinked", {
  account: Schema.String,
  url: Schema.optionalKey(Schema.String),
  message: Schema.String,
});

export const Repos = Tool.make("my_repos", {
  description: "The caller's GitHub repositories",
  success: Schema.Array(Schema.String),
  failure: LinkGitHub,
  dependencies: [HttpClient.HttpClient],
});

export const ReposTools = Toolkit.make(Repos);

export const ReposLive = ReposTools.toLayer({
  my_repos: () =>
    Effect.gen(function* () {
      const github = yield* accounts.user.github.mine;
      yield* github.accessToken;
      return [] as ReadonlyArray<string>;
    }).pipe(
      Effect.catchTag("NotLinked", (error) =>
        Effect.fail(
          LinkGitHub.make({
            account: error.account,
            message: error.message,
            ...(error.url === undefined ? {} : { url: error.url }),
          }),
        ),
      ),
      Effect.catchIf(
        (error) => error._tag !== "NotLinked",
        (error) => Effect.die(error),
      ),
    ),
});
// #endregion failures

const Mcp = McpServer.toolkit(ReposTools).pipe(
  Layer.provide(ReposLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "repos",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
