import { generateLocalCommandSource } from "@executor-js/app-templates";
import {
  AppId,
  LocalCommand,
  StorageError,
  localCommandSecrets,
  secretsInTheYes,
  type Executor,
} from "@executor-js/sdk/core";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { ServerConfig } from "../contracts/config.ts";
import {
  CommandQuestionGone,
  CommandQuestionsApi,
  LocalCommandInvalid,
  LocalCommandsApi,
  PersonRequired,
  type AddLocalCommand,
} from "../contracts/local-commands.ts";
import { connectForApp, connectionKey, connectionUrl } from "./account-connections.ts";
import { bearerMatches, localRequest, requestOrigin } from "./auth.ts";
import { type CommandApprovals } from "./command-approvals.ts";
import { localOwner } from "./owners.ts";

const secretOption =
  /^--?(?:[a-z0-9]+[-_])*(?:key|token|secret|password|passwd|pwd|credentials?|auth|bearer)$/i;
const secretVariable = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?|PAT)$/i;
const secretValue =
  /(?:^|[^A-Za-z0-9])(?:sk-|pk_|sk_|rk_|ghp_|gho_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza|eyJ[A-Za-z0-9_-]{8})[A-Za-z0-9_-]{8,}/;

const addressPassword = (text: string) => {
  const found = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*:([^\s/?#@]+)@/i.exec(text)?.[1];
  return found !== undefined;
};

const openText = (argument: LocalCommand["args"][number] | undefined) =>
  typeof argument === "object"
    ? argument.map((piece) => (typeof piece === "string" ? piece : "")).join("")
    : (argument ?? "");
const holdsSecret = (argument: LocalCommand["args"][number]) =>
  typeof argument === "object" && argument.some((piece) => typeof piece !== "string");

const openSecret = (command: LocalCommand) => {
  for (const [index, argument] of command.args.entries()) {
    const text = openText(argument);
    const previous = openText(command.args[index - 1]);
    if (text === "") continue;
    const [option = "", ...value] = text.split("=");
    if (
      secretValue.test(text) ||
      addressPassword(text) ||
      (value.join("=") !== "" && secretOption.test(option)) ||
      (secretOption.test(previous) && !text.startsWith("-") && !holdsSecret(argument))
    )
      return `Argument ${index + 1} looks like it contains a secret. Name it instead: [{ "secret": "API_KEY" }] for the whole argument, or ["--key=", { "secret": "API_KEY" }] for a part of it.`;
  }
  for (const [name, value] of Object.entries(command.env))
    if (
      typeof value === "string" &&
      value !== "" &&
      (secretVariable.test(name) || secretValue.test(value) || addressPassword(value))
    )
      return `The variable ${name} looks like a secret. Write "${name}": { "secret": true } instead of its value.`;
  return undefined;
};

const commandOf = ({ command, args, cwd, env }: AddLocalCommand) =>
  Schema.decodeUnknownEffect(LocalCommand)({
    command,
    args: args ?? [],
    env: env ?? {},
    ...(cwd === undefined ? {} : { cwd }),
  }).pipe(
    Effect.mapError((error) => new LocalCommandInvalid({ message: error.message })),
    Effect.tap((decoded) => {
      if (/\s/.test(command) && !/[\\/]/.test(command))
        return Effect.fail(
          new LocalCommandInvalid({
            message:
              "command must be the program alone, such as npx. Put everything after it into args, one entry per argument.",
          }),
        );
      const found = openSecret(decoded);
      return found === undefined
        ? Effect.void
        : Effect.fail(
            new LocalCommandInvalid({
              message: `${found} Nothing was saved. If the value was in the chat, tell the user to replace it with a new one at the service.`,
            }),
          );
    }),
  );

export const localCommandRoutes = (
  executor: Executor,
  config: ServerConfig,
  approvals: CommandApprovals,
  answered: (
    asked: { readonly app: string; readonly command: LocalCommand },
    allow: boolean,
  ) => void,
) => {
  const personOnly = Effect.gen(function* () {
    const request = yield* localRequest(config.port, config.browserOrigin);
    if (
      request.headers.origin !== undefined ||
      request.headers.cookie !== undefined ||
      !bearerMatches(request.headers.authorization, [config.password])
    )
      return yield* new PersonRequired();
  });
  const shown = approvals.open.pipe(
    Effect.flatMap(
      Effect.forEach((question) =>
        executor.apps.get({ app: AppId.make(question.app) }).pipe(
          Effect.map((app) => Option.some({ question, name: app.name })),
          Effect.catchTag("AppNotFound", () =>
            Effect.as(approvals.forget(question.app), Option.none()),
          ),
        ),
      ),
    ),
    Effect.map((found) =>
      found.flatMap((entry) =>
        Option.isNone(entry)
          ? []
          : [
              {
                id: entry.value.question.id,
                app: entry.value.name,
                command: entry.value.question.command,
                secretChanged: entry.value.question.secretChanged,
                refused: entry.value.question.refused,
                ...(entry.value.question.before === undefined
                  ? {}
                  : { before: entry.value.question.before }),
              },
            ],
      ),
    ),
  );
  const questions = HttpApiBuilder.group(CommandQuestionsApi, "commandQuestions", (handlers) =>
    handlers
      .handle("list", ({ query }) =>
        personOnly.pipe(
          Effect.andThen(query.wait === undefined ? Effect.void : approvals.waitForWindow),
          Effect.andThen(shown),
          Effect.map((questions) => ({ questions })),
        ),
      )
      .handle("answer", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* personOnly;
          const asked = yield* approvals.answer(params.question, payload.allow);
          yield* executor.apps
            .get({ app: AppId.make(asked.app) })
            .pipe(
              Effect.catchTag("AppNotFound", () =>
                Effect.andThen(approvals.forget(asked.app), new CommandQuestionGone()),
              ),
            );
          answered(asked, payload.allow);
        }),
      ),
  );
  const secretsLink = (app: AppId) =>
    Effect.gen(function* () {
      const request = yield* localRequest(config.port, config.browserOrigin);
      const connection = yield* connectForApp(executor, undefined, {
        target: { app, requirement: "service", scope: "user" },
      }).pipe(
        Effect.catchTag(
          ["ProviderNotFound", "AccountConnectionNotFound", "AccountConnectionTargetChanged"],
          () => Effect.fail(new StorageError()),
        ),
      );
      const key = yield* connectionKey(config, globalThis.crypto);
      const url = yield* connectionUrl(
        globalThis.crypto,
        key,
        connection.id,
        requestOrigin(config, request),
      );
      return Redacted.make(url.href);
    });
  const adding = HttpApiBuilder.group(LocalCommandsApi, "localCommands", (handlers) =>
    handlers.handle("add", ({ payload }) =>
      Effect.gen(function* () {
        const command = yield* commandOf(payload);
        const source = yield* generateLocalCommandSource(payload.name, command).pipe(
          Effect.mapError(({ reason }) => new LocalCommandInvalid({ message: reason })),
        );
        const { app } = yield* executor.apps.deploy({
          owner: localOwner,
          name: payload.name,
          files: source.files,
        });
        const secrets = localCommandSecrets(command);
        const secretsUrl = secrets.length === 0 ? undefined : yield* secretsLink(app.id);
        const { refused } =
          secretsInTheYes(command).length > 0
            ? { refused: undefined }
            : yield* approvals.check(app.id, command, new Map());
        const enter = `Give the user the whole secretsUrl, which opens only with its #token, to enter ${secrets.join(", ")}. Never ask for it in chat.`;
        const next = [
          ...(secretsUrl === undefined ? [] : [enter]),
          refused ??
            "The command has not run. Once the secrets are saved, use a tool of this app: Executor then asks the person at this computer to allow the command, and the answer says where. You can't answer for them.",
          `Its tools are then in the app ${app.slug}: find them with search.`,
        ].join(" ");
        return {
          app: app.id,
          slug: app.slug,
          ...(secretsUrl === undefined ? {} : { secretsUrl }),
          next,
        };
      }),
    ),
  );
  return {
    questions: HttpApiBuilder.layer(CommandQuestionsApi).pipe(Layer.provide(questions)),
    adding: HttpApiBuilder.layer(LocalCommandsApi).pipe(Layer.provide(adding)),
  };
};
