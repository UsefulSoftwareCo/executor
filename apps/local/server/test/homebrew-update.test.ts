import { createServer } from "node:http";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConfigProvider, Console, Effect, Option, Schema } from "effect";
import { outdatedCli } from "../src/implementation/update-notice.ts";
import { upgrade } from "../src/implementation/upgrade.ts";
import declarations from "./homebrew-update.verifies.ts";

const registry = (tags: Readonly<Record<string, string>>) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly url: string; readonly close: () => void }>((resume) => {
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(tags));
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({ url: `http://127.0.0.1:${port}`, close: () => void server.close() }),
        );
      });
    }),
    ({ close }) => Effect.sync(close),
  );

const told = (
  installed: { readonly formula: string; readonly version: string },
  tags: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const { url } = yield* registry(tags);
    const entry = `/opt/homebrew/Cellar/${installed.formula}/${installed.version}/libexec/executor`;
    const printed: Array<string> = [];
    const configured = Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        EXECUTOR_BUILD_VERSION: installed.version,
        EXECUTOR_NPM_REGISTRY: url,
      }),
    );
    const notice = yield* outdatedCli(entry).pipe(configured);
    yield* upgrade(
      { version: Option.none(), method: Option.none(), yes: false, rollback: false },
      { entry, node: undefined, executable: entry, platform: "darwin", arch: "arm64" },
    ).pipe(
      configured,
      Effect.provideService(Console.Console, {
        ...globalThis.console,
        log: (line: string) => void printed.push(line),
      }),
    );
    return { notice, printed };
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const versions = {
  "executor-beta": "2.0.0-beta.120",
  "executor-next": "2.1.0-beta.3",
  executor: "2.0.1",
};
const patch = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }));
const everywhere = (newer: string) => ({ latest: newer, beta: newer, next: newer });
const sentences = (version: string, newer: string, command: string) => ({
  notice: `This CLI (v${version}) is out of date; the latest is v${newer}. Run: ${command}`,
  printed: [
    `This Executor was installed with Homebrew, which keeps it up to date. Run: ${command}`,
  ],
});

tests(declarations, {
  "names-the-installed-formula": property(
    { installed: Schema.Literals(["executor-beta", "executor-next"]), patch },
    ({ installed, patch }) =>
      Effect.gen(function* () {
        const version = versions[installed];
        const newer = `2.1.${patch}`;
        expect(yield* told({ formula: installed, version }, everywhere(newer))).toEqual(
          sentences(version, newer, `brew upgrade ${installed}`),
        );
      }),
  ),
  "stable-is-not-taken-for-the-app": property({ patch }, ({ patch }) =>
    Effect.gen(function* () {
      const version = versions.executor;
      const newer = `2.1.${patch}`;
      expect(yield* told({ formula: "executor", version }, everywhere(newer))).toEqual(
        sentences(version, newer, "brew upgrade --formula executor"),
      );
    }),
  ),
});
