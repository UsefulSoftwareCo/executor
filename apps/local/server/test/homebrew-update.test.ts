import { createServer } from "node:http";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConfigProvider, Effect, Schema } from "effect";
import { outdatedCli } from "../src/implementation/update-notice.ts";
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

const notice = (
  installed: { readonly formula: string; readonly version: string },
  tags: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const { url } = yield* registry(tags);
    return yield* outdatedCli(
      `/opt/homebrew/Cellar/${installed.formula}/${installed.version}/libexec/executor`,
    ).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          EXECUTOR_BUILD_VERSION: installed.version,
          EXECUTOR_NPM_REGISTRY: url,
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

tests(declarations, {
  "names-the-installed-formula": property(
    {
      installed: Schema.Literals(["executor-beta", "executor-next", "executor"]),
      patch: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 })),
    },
    ({ installed, patch }) =>
      Effect.gen(function* () {
        const version = {
          "executor-beta": "2.0.0-beta.120",
          "executor-next": "2.1.0-beta.3",
          executor: "2.0.1",
        }[installed];
        const newer = `2.1.${patch}`;
        const tags = { latest: newer, beta: newer, next: newer };
        expect(yield* notice({ formula: installed, version }, tags)).toBe(
          `This CLI (v${version}) is out of date; the latest is v${newer}. Run: brew upgrade ${installed}`,
        );
      }),
  ),
});
