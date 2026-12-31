import {
  AppHostUnavailable,
  AppId,
  AppNameTaken,
  AppName,
  AppNotFound,
  AppSlugTaken,
  AppVersionChanged,
  AccountNotFound,
  AccountSelectionInvalid,
  BuildMemoryExceeded,
  CredentialsError,
  DeployLimitReached,
  HttpUrl,
  LocalCommand,
  MarkdownUnavailable,
  RequestRejection,
  SkillDefinitionInvalid,
  StorageError,
  VersionBuildFailed,
  sourceErrors,
} from "@executor-js/sdk/core";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AuthForbidden } from "./auth.ts";

export const commandQuestionWaitMillis = 20_000;

export const CommandQuestion = Schema.Struct({
  id: Schema.NonEmptyString,
  app: Schema.String,
  command: LocalCommand,
  before: Schema.optionalKey(LocalCommand),
  secretChanged: Schema.Boolean,
  refused: Schema.Boolean,
});
export type CommandQuestion = typeof CommandQuestion.Type;

export class PersonRequired extends Schema.TaggedError<PersonRequired>()(
  "PersonRequired",
  {},
  {
    httpApiStatus: 403,
    description:
      "Only the person at this computer can see and answer this, in Executor's window or with `executor local-commands` in a terminal.",
  },
) {}

export class CommandQuestionGone extends Schema.TaggedError<CommandQuestionGone>()(
  "CommandQuestionGone",
  {},
  { httpApiStatus: 409 },
) {}

const access = [AuthForbidden, PersonRequired] as const;
export const CommandQuestionsApi = HttpApi.make("command-questions").add(
  HttpApiGroup.make("commandQuestions")
    .add(
      HttpApiEndpoint.get("list", "/api/local-commands/questions", {
        query: Schema.Struct({ wait: Schema.optional(Schema.Literal("window")) }),
        success: Schema.Struct({ questions: Schema.Array(CommandQuestion) }),
        error: [...access, StorageError],
      }),
    )
    .add(
      HttpApiEndpoint.post("answer", "/api/local-commands/questions/:question", {
        params: { question: Schema.NonEmptyString },
        payload: Schema.Struct({ allow: Schema.Boolean }),
        error: [...access, StorageError, CommandQuestionGone],
      }),
    ),
);

export class LocalCommandInvalid extends Schema.TaggedError<LocalCommandInvalid>()(
  "LocalCommandInvalid",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

const SecretName = Schema.Struct({ secret: Schema.String });

export const AddLocalCommand = Schema.Struct({
  name: AppName,
  command: Schema.NonEmptyString.annotate({
    description:
      'The program alone, such as "npx", "uvx", "node" or a full path. Never a shell line.',
  }),
  args: Schema.optional(
    Schema.Array(
      Schema.Union([Schema.String, Schema.Array(Schema.Union([Schema.String, SecretName]))]),
    ).annotate({
      description:
        'One entry per argument. Name a secret instead of writing it: [{ "secret": "API_KEY" }], or inside a longer argument ["--key=", { "secret": "API_KEY" }].',
    }),
  ),
  cwd: Schema.optional(
    Schema.NonEmptyString.annotate({
      description: "Full path of the working folder. Default: the user's home folder.",
    }),
  ),
  env: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Struct({ secret: Schema.Literal(true) })]),
    ).annotate({
      description:
        'Environment variables: a plain value, or { "secret": true } for an API key, token or password.',
    }),
  ),
});
export type AddLocalCommand = typeof AddLocalCommand.Type;

export const AddedLocalCommand = Schema.Struct({
  app: AppId,
  slug: Schema.String,
  secretsUrl: Schema.optionalKey(Schema.RedactedFromValue(HttpUrl)),
  next: Schema.String,
});

export const LocalCommandsApi = HttpApi.make("local-commands")
  .add(
    HttpApiGroup.make("localCommands").add(
      HttpApiEndpoint.post("add", "/v1/local-commands", {
        payload: AddLocalCommand,
        success: AddedLocalCommand,
        error: [
          LocalCommandInvalid,
          AuthForbidden,
          CredentialsError,
          StorageError,
          ...sourceErrors,
          VersionBuildFailed,
          BuildMemoryExceeded,
          MarkdownUnavailable,
          AppHostUnavailable,
          DeployLimitReached,
          SkillDefinitionInvalid,
          AppNameTaken,
          AppSlugTaken,
          AppNotFound,
          AppVersionChanged,
          AccountNotFound,
          AccountSelectionInvalid,
        ],
      })
        .annotate(OpenApi.Summary, "Add a local MCP server that starts with a command")
        .annotate(
          OpenApi.Description,
          "Add an MCP server that runs as a command on this computer (a stdio server, such as `npx -y some-mcp` or `uvx some-mcp`, or a `command`/`args`/`env` entry of an mcp.json). Executor saves it as an app, starts the command when its tools are used, keeps it running between calls and stops it when idle. The command doesn't run until the person at this computer allows it in Executor's window or terminal; you can't answer for them. Follow `next` in the result. Never write a secret here or ask for one in chat: name it, and give the user `secretsUrl`, where they enter it. For a server with a web address, make an app with `mcpRouter` instead.",
        ),
    ),
  )
  .middleware(RequestRejection);
