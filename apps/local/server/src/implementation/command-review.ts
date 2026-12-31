import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Console, Effect, Option, Schedule, Terminal } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { CommandQuestionsApi, type CommandQuestion } from "../contracts/local-commands.ts";
import { ServiceFailed } from "../contracts/service.ts";
import { CommandReviewRefused } from "../contracts/startup.ts";
import { questionNotes, questionRows, questionTitle } from "./command-question.ts";
import { registered, type RunningService } from "./service-client.ts";
import { serviceDirectory } from "./service-files.ts";

const agentTools: ReadonlyArray<string> = [
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
  "GOOSE_TERMINAL",
  "AI_AGENT",
  "AGENT",
];

const rowText = ({ label, now, before }: ReturnType<typeof questionRows>[number]) =>
  before === undefined
    ? [`  ${label}: ${now ?? ""}`]
    : [`  ${label}: CHANGED`, `    before: ${before}`, `    now:    ${now ?? ""}`];

export const questionText = (question: CommandQuestion) =>
  [
    questionTitle(question),
    "",
    ...questionRows(question).flatMap(rowText),
    "",
    ...questionNotes(question),
  ].join("\n");

const client = (service: RunningService) =>
  HttpApiClient.make(CommandQuestionsApi, {
    baseUrl: service.url,
    transformClient: (http) =>
      http.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(service.password))),
  });

export const reviewCommands = Effect.gen(function* () {
  const tool = agentTools.find((name) => (process.env[name] ?? "") !== "");
  if (tool !== undefined || process.stdin.isTTY !== true || process.stdout.isTTY !== true)
    return yield* new CommandReviewRefused({
      message:
        tool !== undefined
          ? "Only the person at this computer may answer here, and this terminal was started by an agent. Nothing was changed. Open a terminal yourself and run this command there."
          : "Only the person at this computer may answer here, and this is not a terminal. Nothing was changed. Ask them to run `executor local-commands` in a terminal they opened themselves.",
    });
  const directory = yield* serviceDirectory;
  const found = yield* registered(directory).pipe(
    Effect.repeat({
      while: (found) => Option.isSome(found) && found.value.status !== "ready",
      schedule: Schedule.spaced("500 millis").pipe(Schedule.upTo({ duration: "30 seconds" })),
    }),
  );
  if (Option.isNone(found))
    return yield* new CommandReviewRefused({
      message:
        "Executor is not running, so no command is waiting. Start it with `executor`, use the app again, then run this command.",
    });
  if (found.value.status !== "ready")
    return yield* new CommandReviewRefused({
      message: "Executor is running but does not answer yet. Try again in a moment.",
    });
  const terminal = yield* Terminal.Terminal;
  const api = yield* client(found.value);
  const { questions } = yield* api.commandQuestions.list({ query: {} });
  if (questions.length === 0) return yield* Console.log("No command is waiting for your answer.");
  for (const question of questions) {
    yield* Console.log(`\n${questionText(question)}\n`);
    yield* terminal.display("Type allow to let it run, or no to refuse it: ");
    const typed = (yield* terminal.readLine).trim().toLowerCase();
    if (typed !== "allow" && typed !== "no") {
      yield* Console.log("Nothing was changed. The command still waits for your answer.");
      continue;
    }
    yield* api.commandQuestions
      .answer({ params: { question: question.id }, payload: { allow: typed === "allow" } })
      .pipe(
        Effect.andThen(
          Console.log(
            typed === "allow"
              ? "Allowed. It starts now. The first start can take a minute or two if it downloads the program."
              : "Refused. The command will not run.",
          ),
        ),
        Effect.catchTag("CommandQuestionGone", () =>
          Console.log(
            "The command changed or was answered elsewhere meanwhile, so nothing was changed. Run this again.",
          ),
        ),
      );
  }
}).pipe(
  Effect.catchTags({
    HttpClientError: () => new ServiceFailed({ reason: "unreachable", detail: "the local server" }),
    SchemaError: () => new ServiceFailed({ reason: "unreachable", detail: "the local server" }),
  }),
  Effect.provide(NodeHttpClient.layerNodeHttp),
);
