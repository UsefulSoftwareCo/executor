import { Config, Effect, Option } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const displayReachable = (platform: string) =>
  Effect.gen(function* () {
    const variable = (name: string) =>
      Config.String(name).pipe(Config.option, Config.map(Option.isSome));
    const remote = (yield* variable("SSH_CONNECTION")) || (yield* variable("SSH_TTY"));
    const display = (yield* variable("DISPLAY")) || (yield* variable("WAYLAND_DISPLAY"));
    return !remote && (platform !== "linux" || display);
  }).pipe(Effect.orElseSucceed(() => false));

// external: a Secret Service call on a locked collection waits for an unlock prompt, and its native
// thread blocks process.exit until answered, so a timeout cannot recover where no prompt can show.
export const osStoreLocked = Effect.gen(function* () {
  if (process.platform !== "linux" || (yield* displayReachable(process.platform))) return false;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const answer = yield* spawner.string(
    ChildProcess.make(
      "busctl",
      [
        "--user",
        "--timeout=2",
        "get-property",
        "org.freedesktop.secrets",
        "/org/freedesktop/secrets/aliases/default",
        "org.freedesktop.Secret.Collection",
        "Locked",
      ],
      { stdin: "ignore", stderr: "ignore" },
    ),
  );
  return answer.trim() === "b true";
}).pipe(
  Effect.timeout("3 seconds"),
  Effect.orElseSucceed(() => false),
);
