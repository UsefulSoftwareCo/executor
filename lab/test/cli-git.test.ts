import { expect } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { makeNormaliser, openCli, property, tests } from "@executor-js/lab";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { Effect, Exit, FileSystem, Path, Schema } from "effect";
import declarations from "./cli-git.verifies.ts";

const helperScript = (log: string, password: string) =>
  [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'const input = process.argv[4] === "get" ? readFileSync(0, "utf8") : "";',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input, home: process.env.HOME }) + "\\n");`,
    `if (process.argv[4] === "get") process.stdout.write(${JSON.stringify(`username=executor\npassword=${password}\n`)});`,
  ].join("\n");

const gitServer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly url: string;
        readonly seen: Array<string>;
        readonly close: () => void;
      }>((resolve) => {
        const seen: Array<string> = [];
        const server = createServer((request, response) => {
          const authorization = request.headers.authorization;
          if (authorization === undefined) {
            response.writeHead(401, { "www-authenticate": 'Basic realm="Executor"' });
            response.end();
            return;
          }
          seen.push(authorization);
          response.writeHead(404);
          response.end();
        });
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          const port = typeof address === "object" && address !== null ? address.port : 0;
          resolve({ url: `http://127.0.0.1:${port}`, seen, close: () => server.close() });
        });
      }),
  ),
  (server) => Effect.sync(server.close),
);

tests(declarations, {
  "git-uses-executor-credentials-only": property(
    { password: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{8,24}$/u)) },
    ({ password }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const log = path.join(root, "helper.log");
          const bin = path.join(root, "checkout", "apps/local/server/src");
          yield* fs.makeDirectory(bin, { recursive: true });
          yield* fs.writeFileString(path.join(bin, "bin.ts"), helperScript(log, password));
          yield* fs.writeFileString(log, "");
          const server = yield* gitServer;
          const cli = yield* openCli({
            checkout: path.join(root, "checkout"),
            directory: path.join(root, "journey"),
            host: undefined,
            apiKey: undefined,
            normaliser: makeNormaliser({ t0: undefined, paths: {} }),
          });
          const url = `${server.url}/lab/notes.git`;
          const cloned = yield* cli.git(["clone", url, "notes"], {
            masked: [{ text: password, as: "<password>", because: "the helper's password" }],
          });
          expect(cloned.exitCode).not.toBe(0);

          const asked = (yield* fs.readFileString(log))
            .split("\n")
            .filter((line) => line !== "")
            .map(
              (line) => JSON.parse(line) as { args: Array<string>; input: string; home: string },
            );
          const get = asked.find((entry) => entry.args.at(-1) === "get");
          expect(get?.args).toEqual(["apps", "credential", "get"]);
          expect(get?.input).toContain("protocol=http\n");
          expect(get?.input).toContain(`host=${new URL(server.url).host}\n`);
          expect(get?.input).toContain("path=lab/notes.git");
          expect(get?.home).toBe(path.join(root, "journey", "home"));
          expect(server.seen).toContain(
            `Basic ${Buffer.from(`executor:${password}`).toString("base64")}`,
          );

          const refused = [
            cli.git(["config", "core.editor", "true"]),
            cli.git(["clone", "--upload-pack=touch owned", url]),
            cli.git(["clone", "ext::sh -c touch% owned", "notes"]),
            cli.git(["-c", "credential.helper=store", "clone", url]),
            cli.git(["log"], { in: "../outside" }),
            cli.git(["log"], { in: "/tmp" }),
          ];
          for (const attempt of refused)
            expect(Exit.hasDies(yield* Effect.exit(attempt))).toBe(true);
          expect(yield* fs.exists(path.join(root, "journey", "work", "owned"))).toBe(false);

          const transcript = yield* cli.transcript;
          expect(transcript).toContain("git runs with Executor's credential helper");
          expect(transcript).toContain("$ git clone http://<loopback>/lab/notes.git notes");
          expect(transcript).not.toContain(password);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 5 },
  ),
  "git-prints-whole-commit-ids": property(
    { message: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z ]{2,30}$/u)) },
    ({ message }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const source = path.join(root, "source");
          yield* fs.makeDirectory(source);
          const plain = (args: ReadonlyArray<string>, at: number) =>
            execFileSync("git", [...args], {
              cwd: source,
              encoding: "utf8",
              env: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: "/dev/null",
                GIT_AUTHOR_NAME: "Lab Person",
                GIT_AUTHOR_EMAIL: "person@lab.invalid",
                GIT_COMMITTER_NAME: "Lab Person",
                GIT_COMMITTER_EMAIL: "person@lab.invalid",
                GIT_AUTHOR_DATE: `${1_700_000_000 + at} +0000`,
                GIT_COMMITTER_DATE: `${1_700_000_000 + at} +0000`,
              },
            }).trim();
          plain(["init", "-q", "-b", "main"], 0);
          yield* fs.writeFileString(path.join(source, "index.ts"), "export {};\n");
          plain(["add", "index.ts"], 0);
          plain(["commit", "-q", "-m", message], 0);
          let at = 0;
          while (!/^\d{7}$/u.test(plain(["rev-parse", "--short=7", "HEAD"], at)))
            plain(["commit", "-q", "--amend", "--no-edit", "--reset-author"], ++at);
          const short = plain(["rev-parse", "--short=7", "HEAD"], at);
          const whole = plain(["rev-parse", "HEAD"], at);
          const cli = yield* openCli({
            checkout: path.join(root, "checkout"),
            directory: path.join(root, "journey"),
            host: undefined,
            apiKey: undefined,
            normaliser: makeNormaliser({ t0: undefined, paths: {} }),
          });
          expect((yield* cli.git(["clone", source, "copy"])).exitCode).toBe(0);
          const log = yield* cli.git(["log", "--oneline"], { in: "copy" });
          expect(log.rawStdout.trim()).toBe(`${whole} ${message}`);
          const transcript = yield* cli.transcript;
          expect(transcript).toContain(`$ (cd copy && git log --oneline)`);
          expect(transcript).not.toContain(short);
          expect(transcript).toMatch(new RegExp(`<id:\\d+> ${message}`, "u"));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 3 },
  ),
});
