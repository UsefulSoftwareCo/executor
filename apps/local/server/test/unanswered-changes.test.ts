import { expect } from "@effect/vitest";
import { checkoutCli, fixedAnswer, startFixedServer, tests, writeCliFiles } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./unanswered-changes.verifies.ts";

const environment = { EXECUTOR_API_KEY: "a-local-key" };
const checked = "If this command changes something, check what it did before you run it again.";
const unanswered = Effect.map(
  startFixedServer(
    {},
    { name: "failing host", methods: ["GET", "POST"], otherwise: fixedAnswer(500, {}) },
  ),
  (failing) => [
    { host: failing.url, code: "UnexpectedStatus" },
    { host: "http://127.0.0.1:1", code: "HostUnreachable" },
  ],
);
const refusing = (status: number) =>
  startFixedServer(
    {},
    { name: "refusing host", methods: ["GET", "POST"], otherwise: fixedAnswer(status, {}) },
  );
const commit = "0".repeat(40);
const commands = [
  ["deploy", "--app", "app_notes", "--commit", commit],
  ["copy", "--app", "app_notes", "--name", "Copy"],
  ["install", "--package", "@notes.example.com/notes", "--commit", commit, "--name", "Notes"],
];
const vite = `import { mkdirSync, writeFileSync } from "node:fs";
const output = process.argv[process.argv.indexOf("--outDir") + 1];
mkdirSync(output, { recursive: true });
writeFileSync(output + "/index.html", "<!doctype html>");
`;

const everyCommandChecksFirst = ({
  host,
  code,
}: {
  readonly host: string;
  readonly code: string;
}) =>
  Effect.gen(function* () {
    const cli = yield* checkoutCli({ host });
    for (const command of commands) {
      const ended = yield* cli.run(["apps", ...command], { environment });
      expect(ended.exitCode).toBe(1);
      for (const said of [ended.rawStdout, ended.stderr]) {
        expect(said).toContain(code);
        expect(said).toContain(checked);
        expect(said).not.toMatch(/\bretry\b|run the command again|nothing was saved/iu);
        expect(said).not.toMatch(/no longer serves|unneeded files from the source/iu);
      }
    }
  });

tests(declarations, {
  "an-unanswered-change-is-checked-first": () =>
    Effect.gen(function* () {
      yield* Effect.forEach(yield* unanswered, everyCommandChecksFirst, { discard: true });
    }).pipe(Effect.scoped),
  "an-unserved-change-is-checked-first": () =>
    Effect.gen(function* () {
      const { url } = yield* refusing(404);
      yield* everyCommandChecksFirst({ host: url, code: "NotFound" });
    }).pipe(Effect.scoped),
  "a-too-large-change-is-checked-first": () =>
    Effect.gen(function* () {
      const { url } = yield* refusing(413);
      yield* everyCommandChecksFirst({ host: url, code: "RequestTooLarge" });
    }).pipe(Effect.scoped),
  "deploy-help-promises-no-unchanged-version": () =>
    Effect.gen(function* () {
      const cli = yield* checkoutCli({ host: "http://127.0.0.1:1" });
      const help = yield* cli.run(["apps", "deploy", "--help"], { environment });
      expect(help.exitCode).toBe(0);
      const said = help.rawStdout.replaceAll(/\s+/gu, " ");
      expect(said).toContain("check the app before you deploy again");
      expect(said).not.toMatch(/leaves the active version unchanged/iu);
    }).pipe(Effect.scoped),
  "an-own-page-build-is-checked-first": () =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        yield* unanswered,
        ({ host, code }) =>
          Effect.gen(function* () {
            const cli = yield* checkoutCli({ host });
            yield* writeCliFiles(cli, {
              "notes/index.ts": "export default {};",
              "notes/package.json": JSON.stringify({
                name: "notes",
                private: true,
                type: "module",
                dependencies: { apps: "2.0.0-next.4" },
              }),
              "notes/ui/index.html": "<!doctype html>",
              "notes/ui/vite.config.ts": "export default {};",
              "notes/node_modules/vite/package.json": JSON.stringify({
                name: "vite",
                type: "module",
              }),
              "notes/node_modules/vite/bin/vite.js": vite,
            });
            const ended = yield* cli.run(
              ["apps", "deploy", "--files", "notes", "--app", "app_notes"],
              { environment },
            );
            expect(ended.exitCode).toBe(1);
            expect(ended.stderr).toContain("the app's own Vite");
            const said = ended.rawStdout;
            expect(said).toContain(code);
            expect(said).toContain(checked);
            expect(said).toContain("the app's own page build may also have run on this computer");
            expect(said).not.toMatch(/\bretry\b/iu);
          }),
        { discard: true },
      );
    }).pipe(Effect.scoped),
});
