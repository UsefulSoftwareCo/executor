import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  args: Schema.String,
  exitCode: Schema.Number,
  output: Schema.String,
}) {}

export const gitClient = (options: {
  readonly user: string;
  readonly password: Redacted.Redacted<string>;
  readonly author: { readonly name: string; readonly email: string };
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "lab-git-" });
    const credentials = Buffer.from(`${options.user}:${Redacted.value(options.password)}`).toString(
      "base64",
    );
    const run = (directory: string, args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            "git",
            ["-c", `http.extraHeader=Authorization: Basic ${credentials}`, ...args],
            {
              cwd: path.join(home, directory),
              env: {
                PATH: process.env.PATH ?? "",
                HOME: home,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: "/dev/null",
                GIT_TERMINAL_PROMPT: "0",
                GIT_AUTHOR_NAME: options.author.name,
                GIT_AUTHOR_EMAIL: options.author.email,
                GIT_COMMITTER_NAME: options.author.name,
                GIT_COMMITTER_EMAIL: options.author.email,
              },
              extendEnv: false,
              stdin: "ignore",
            },
          ),
        );
        const [output, exitCode] = yield* Effect.all(
          [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
          { concurrency: "unbounded" },
        );
        if (Number(exitCode) !== 0)
          return yield* new GitFailed({
            args: args.join(" "),
            exitCode: Number(exitCode),
            output,
          });
        return output;
      }).pipe(Effect.scoped);
    return {
      run,
      read: (file: string) => fs.readFileString(path.join(home, file)),
      write: (file: string, content: string) => fs.writeFileString(path.join(home, file), content),
    };
  }).pipe(Effect.provide(NodeServices.layer));
