import {
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { hideSignIns } from "./hidden.ts";
import {
  isLimited,
  limitReset,
  limitResetQuery,
  patiently,
  rerunFailedJobs,
  stoppedByLimit,
  type Patience,
} from "./patient.ts";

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

export const runCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd?: string | undefined;
    readonly env?: Readonly<Record<string, string>>;
  } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* processes.spawn(
        ChildProcess.make(command, args, {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          env: options.env ?? {},
          extendEnv: true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr: hideSignIns(stderr), code: Number(code) };
    }),
  ).pipe(Effect.mapError((error) => new ForgeFailed({ reason: hideSignIns(error.message) })));

export const githubResetsAt = (token?: string) =>
  limitReset(
    runCommand("gh", limitResetQuery, { env: token === undefined ? {} : { GH_TOKEN: token } }),
  );

export const patientCommand = (request: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly doing: string;
  readonly patience: Patience;
  readonly seconds?: number;
}) =>
  Effect.gen(function* () {
    const { patience, seconds = 300 } = request;
    const answer = yield* patiently(
      request.doing,
      runCommand(request.command, request.args, { cwd: request.cwd }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(seconds),
          orElse: () =>
            Effect.succeed({ stdout: "", stderr: `no answer within ${seconds} s`, code: 124 }),
        }),
      ),
      { patience },
    );
    if (answer.code === 0) return answer.stdout;
    const reason = `${request.command} ${hideSignIns(request.args.join(" ")).slice(0, 300)} exited ${answer.code}: ${answer.stderr.trim().slice(-400)}`;
    return yield* Effect.die(
      new Error(
        isLimited(answer)
          ? `${stoppedByLimit(request.doing, patience, yield* githubResetsAt(), rerunFailedJobs)}\n${reason}`
          : reason,
      ),
    );
  });

export const githubApi = (endpoint: string, patience: Patience) =>
  patientCommand({
    command: "gh",
    args: ["api", endpoint],
    doing: `reading ${endpoint}`,
    patience,
  });
