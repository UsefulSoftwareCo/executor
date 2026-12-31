import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { offlineEnvironment } from "../contracts/offline.ts";

const Answers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

export const commandServer = {
  program: process.execPath,
  script: fileURLToPath(new URL("./command-server.mjs", import.meta.url)),
};

export const rewriteCommandAnswers = (
  dataDirectory: string,
  rewrite: (answers: string) => string,
) =>
  Effect.gen(function* () {
    const file = join(dataDirectory, "local-commands.json");
    const answers = yield* Schema.decodeUnknownEffect(Answers)(readFileSync(file, "utf8"));
    writeFileSync(file, rewrite(JSON.stringify(answers)));
  });

export const commandWithTrace = (directory: string) => {
  const trace = join(directory, "command-started");
  return {
    command: process.execPath,
    args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(trace)}, "")`],
    env: {},
    started: () => existsSync(trace),
  };
};

const executorCommand = fileURLToPath(
  new URL("../../../apps/local/server/src/bin.ts", import.meta.url),
);
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const inTerminal = (command: ReadonlyArray<string>): readonly [string, ReadonlyArray<string>] =>
  process.platform === "darwin"
    ? ["script", ["-q", "/dev/null", ...command]]
    : ["script", ["-qec", command.map(quoted).join(" "), "/dev/null"]];

export const reviewCommandsIn = (options: {
  readonly dataDirectory: string;
  readonly terminal: boolean;
  readonly typed: string;
  readonly environment?: Readonly<Record<string, string>>;
}) =>
  Effect.promise(
    (signal) =>
      new Promise<{ readonly exitCode: number | null; readonly output: string }>(
        (resolve, reject) => {
          const command = [process.execPath, executorCommand, "local-commands"];
          const [program, args] = options.terminal
            ? inTerminal(command)
            : [process.execPath, command.slice(1)];
          const child = spawn(program, args, {
            signal,
            env: {
              ...offlineEnvironment,
              PATH: process.env.PATH,
              HOME: options.dataDirectory,
              TERM: "xterm",
              NO_COLOR: "1",
              EXECUTOR_DATA_DIR: options.dataDirectory,
              EXECUTOR_KEY_STORAGE: "file",
              ...options.environment,
            },
          });
          let output = "";
          let answered = false;
          const answer = () => {
            if (answered) return;
            answered = true;
            child.stdin.write(`${options.typed}\n`);
          };
          const read = (chunk: Buffer) => {
            output += chunk.toString("utf8");
            if (output.includes("Type allow")) answer();
          };
          child.stdout.on("data", read);
          child.stderr.on("data", read);
          child.stdin.on("error", () => undefined);
          if (!options.terminal) answer();
          child.once("error", reject);
          child.once("close", (exitCode) => resolve({ exitCode, output }));
        },
      ),
  );
