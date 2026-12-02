import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { NetworkRecord } from "../../contracts/gate.ts";

export const namespaceVariable = "GATE_NAMESPACE";

const script = () => {
  const value = process.env[namespaceVariable];
  return value === undefined || value === "" ? undefined : value;
};

export const namespaceName = () =>
  script() === undefined ? "this machine's network" : "loopback-only namespace";

export const insideNamespace = (command: string, args: ReadonlyArray<string>) => {
  const netns = script();
  return netns === undefined
    ? { command, args }
    : {
        command: "sudo",
        args: [
          "-E",
          "env",
          `PATH=${process.env.PATH ?? ""}`,
          "GIT_NO_LAZY_FETCH=1",
          "npm_config_offline=true",
          "npm_config_update_notifier=false",
          netns,
          "exec",
          "--",
          command,
          ...args,
        ],
      };
};

export const watchedInsideNamespace = (input: {
  readonly suite: string;
  readonly results: string;
  readonly containers: boolean;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}) =>
  insideNamespace(process.execPath, [
    "scripts/no-network.ts",
    ...(input.containers ? ["--containers"] : []),
    "--suite",
    input.suite,
    "--results",
    input.results,
    "--",
    input.command,
    ...input.args,
  ]);

const NetworkJson = Schema.fromJsonString(NetworkRecord);

export const networkFile = "network.json";

export const readNetwork = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(directory, networkFile);
    if (!(yield* fs.exists(file))) return Option.none<NetworkRecord>();
    return Schema.decodeUnknownOption(NetworkJson)(yield* fs.readFileString(file));
  });

const describeAttempt = (attempt: NetworkRecord["attempts"][number]) =>
  `${attempt.pid === null ? "a process" : `process ${attempt.pid}`} (${attempt.process}) tried to reach ${attempt.via === "dns" ? `the name ${attempt.target}` : `${attempt.target} over ${attempt.via}`}`;

export const networkProblem = (record: Option.Option<NetworkRecord>, suite: string) => {
  if (Option.isNone(record))
    return `${suite} left no ${networkFile}, so nothing shows it ran without a network.`;
  if (record.value.mode !== "isolated")
    return `${suite} ran with a network (${record.value.how}); a verdict needs a loopback-only run.`;
  if (record.value.attempts.length > 0)
    return `${suite} tried to reach outside loopback: ${record.value.attempts.slice(0, 5).map(describeAttempt).join("; ")}${record.value.attempts.length > 5 ? `; and ${record.value.attempts.length - 5} more` : ""}.`;
  return undefined;
};
