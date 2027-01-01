import { expect } from "@effect/vitest";
import { checkoutCli, lockedSignInStore, tests, unansweredKeyStore } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./key-store-wait.verifies.ts";

const newDirectory = { EXECUTOR_KEY_STORAGE: "os", DBUS_SESSION_BUS_ADDRESS: "disabled:" };

const waiting = /waiting for the OS credential store/u;
const beforeTimeout = (found: RegExpMatchArray | undefined) =>
  found?.input?.split("Timed out")[0] ?? "";

tests(declarations, {
  "locked-keyring-stops-the-start": () =>
    Effect.gen(function* () {
      const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
      const result = yield* cli.run(["serve"], {
        host: "none",
        environment: { ...newDirectory, ...(yield* lockedSignInStore) },
      });
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).toContain("the default keyring is locked");
      expect(result.stderr).toContain("gnome-keyring-daemon --replace --unlock");
      expect(result.stderr).toContain("set EXECUTOR_KEY_STORAGE=file");
      expect(result.stderr).toContain("No keys were saved to a file");
    }),
  "an-unanswered-store-is-named": () =>
    Effect.gen(function* () {
      const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
      const environment = {
        ...newDirectory,
        ...(yield* unansweredKeyStore),
      };
      const first = yield* cli.start(["service", "start"], { host: "none", environment });
      expect(beforeTimeout(yield* first.stderrUntil(waiting))).toMatch(waiting);
      yield* first.stop;
      const ended = yield* cli.run(["service", "stop"], { host: "none", environment });
      expect(ended.exitCode, ended.stderr).toBe(0);

      const foreground = yield* cli.start(["serve"], { host: "none", environment });
      expect(beforeTimeout(yield* foreground.stderrUntil(waiting))).toMatch(waiting);
      const second = yield* cli.start(["service", "start"], { host: "none", environment });
      expect(beforeTimeout(yield* second.stderrUntil(waiting))).toMatch(waiting);

      yield* second.stop;

      const chosen = yield* cli.run(["service", "set", "env", "EXECUTOR_KEY_STORAGE", "file"], {
        host: "none",
        environment,
      });
      expect(chosen.exitCode, chosen.stderr).toBe(0);
      expect((yield* cli.run(["service", "status"], { host: "none" })).stdout).toContain("stopped");
    }),
});
