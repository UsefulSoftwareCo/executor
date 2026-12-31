import { Config, Console, Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export class ForgeFailed extends Schema.TaggedError<ForgeFailed>()("ForgeFailed", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface ForgeRun {
  readonly forge: "github-actions";
  readonly id: string;
  readonly attempt: string;
  readonly url: string;
  readonly ref: string;
  readonly sha: string;
  readonly event: string;
  readonly actor: string;
  readonly workflow: string;
  readonly runner: string;
}

const optional = (name: string) => Config.String(name).pipe(Config.option);

export const forgeRun = Effect.gen(function* () {
  const actions = yield* optional("GITHUB_ACTIONS");
  if (Option.isNone(actions) || actions.value !== "true") return Option.none<ForgeRun>();
  const value = (name: string) => Config.String(name).pipe(Config.withDefault(""));
  const server = yield* value("GITHUB_SERVER_URL");
  const repository = yield* value("GITHUB_REPOSITORY");
  const id = yield* value("GITHUB_RUN_ID");
  return Option.some<ForgeRun>({
    forge: "github-actions",
    id,
    attempt: yield* value("GITHUB_RUN_ATTEMPT"),
    url: `${server}/${repository}/actions/runs/${id}`,
    ref: yield* value("GITHUB_REF"),
    sha: yield* value("GITHUB_SHA"),
    event: yield* value("GITHUB_EVENT_NAME"),
    actor: yield* value("GITHUB_TRIGGERING_ACTOR"),
    workflow: yield* value("GITHUB_WORKFLOW_REF"),
    runner: `${yield* value("RUNNER_NAME")} ${yield* value("RUNNER_OS")}-${yield* value("RUNNER_ARCH")}`,
  });
});

const IdToken = Schema.Struct({ value: Schema.String });

export const forgeIdToken = (audience: string) =>
  Effect.gen(function* () {
    const url = yield* optional("ACTIONS_ID_TOKEN_REQUEST_URL");
    const bearer = yield* Config.Redacted("ACTIONS_ID_TOKEN_REQUEST_TOKEN").pipe(Config.option);
    if (Option.isNone(url) || Option.isNone(bearer)) return Option.none<Redacted.Redacted>();
    const http = yield* HttpClient.HttpClient;
    const token = yield* http
      .execute(
        HttpClientRequest.get(url.value).pipe(
          HttpClientRequest.setUrlParam("audience", audience),
          HttpClientRequest.bearerToken(Redacted.value(bearer.value)),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(IdToken)),
        Effect.timeout("30 seconds"),
        Effect.mapError(
          (error) =>
            new ForgeFailed({ reason: `The runner did not hand out an OIDC token: ${error}` }),
        ),
      );
    return Option.some(Redacted.make(token.value));
  }).pipe(Effect.provide(FetchHttpClient.layer));

const appendTo = (variable: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* optional(variable);
    if (Option.isNone(file) || file.value === "") return false;
    yield* fs.writeFileString(file.value, text, { flag: "a" });
    return true;
  });

export const forgeSummary = (markdown: string) =>
  appendTo("GITHUB_STEP_SUMMARY", `${markdown}\n`).pipe(Effect.asVoid);

export const forgeOutput = (name: string, value: string) =>
  Effect.gen(function* () {
    const written = yield* appendTo(
      "GITHUB_OUTPUT",
      `${name}<<__ci_output__\n${value}\n__ci_output__\n`,
    );
    if (!written) yield* Console.log(`output ${name}=${value}`);
  });

export const forgeNotice = (level: "notice" | "warning" | "error", title: string, line: string) =>
  Effect.gen(function* () {
    const run = yield* forgeRun;
    yield* Console.log(
      Option.isSome(run)
        ? `::${level} title=${title}::${line.replaceAll("\n", "%0A")}`
        : `${level}: ${title}: ${line}`,
    );
  });
