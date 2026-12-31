import { expect } from "@effect/vitest";
import { checkoutCli, freePort, stoppedHelper, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./stopped-helper.verifies.ts";

const said = (stderr: string) =>
  stderr
    .split("\n")
    .filter((line) => !line.startsWith("{"))
    .join("\n");

const cases = [
  { prints: [], shows: "It printed no error output that Executor could read.", logs: '"' },
  {
    prints: [
      ...Array.from({ length: 11 }, (_, line) => `helper line ${line + 1}.`),
      "cannot reach https://me:made-up@password@registry.test/ with Basic bWU6cHc=",
    ],
    shows: `The last lines of its error output:\n${Array.from({ length: 9 }, (_, line) => `  helper line ${line + 3}.`).join("\n")}\n  cannot reach https://[redacted]@registry.test/ with Basic [redacted]\n`,
    logs: "helper line 3.\\n",
  },
];

tests(declarations, {
  "a-stopped-helper-is-named": () =>
    Effect.forEach(
      cases,
      ({ prints, shows, logs }) =>
        Effect.gen(function* () {
          const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
          const helper = yield* stoppedHelper({ exitCode: 53, prints });
          const environment = { ...helper.environment, EXECUTOR_PORT: String(yield* freePort) };
          for (const command of [["serve"], ["service", "start"]]) {
            const result = yield* cli.run(command, { host: "none", environment });
            const text = said(result.stderr);
            expect(result.exitCode, text).toBe(1);
            expect(text).toContain(
              "its helper program workerd, which runs your apps, stopped before it was ready (exit code 53).",
            );
            expect(text).toContain(shows);
            expect(text).toContain(`Log: ${helper.log}`);
            expect(text).toContain("Next step: ");
            expect(text).not.toContain("helper line 2.");
            expect(text).not.toMatch(/EPIPE|node:|^\s+at /mu);
          }
          const logged = yield* helper.logged;
          expect(logged).toContain('"startup.helper_exit_code":53');
          expect(logged).toContain(`"startup.helper_output":"${logs}`);
          expect(logged).not.toMatch(/made-up|password@|bWU6cHc=/u);
        }),
      { concurrency: 2 },
    ),
});
