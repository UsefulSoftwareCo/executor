import { Console, Effect } from "effect";
import { CliOutput } from "effect/cli";

const executor1Commands = new Set([
  "executor daemon",
  "executor docs",
  "executor install",
  "executor open",
  "executor server",
  "executor service install",
  "executor service uninstall",
  "executor tools",
  "executor web",
]);

const version = process.env.EXECUTOR_BUILD_VERSION ?? "0.0.0-dev";

export const commandPresenter: CliOutput.Presenter = {
  present: (event) => {
    if (event._tag === "InvalidInvocation") {
      const former = event.errors
        .flatMap((error) =>
          error._tag === "UnknownSubcommand"
            ? [[...(error.parent ?? event.commandPath), error.subcommand].join(" ")]
            : [],
        )
        .find((command) => executor1Commands.has(command));
      if (former !== undefined)
        return Console.error(
          `${former} is an Executor 1 command, and this is Executor ${version}, which does not have it. To run it with Executor 1: npx executor@1${former.slice("executor".length)}`,
        );
    }
    const presented = CliOutput.defaultPresenter.present(event);
    return event._tag !== "Version" && event.commandPath[1] === "mcp"
      ? Console.consoleWith((console) =>
          Effect.provideService(presented, Console.Console, { ...console, log: console.error }),
        )
      : presented;
  },
};
