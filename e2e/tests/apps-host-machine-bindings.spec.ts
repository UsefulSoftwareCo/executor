import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })(
  "the app host's machine bindings",
  (it) => {
    it.effect("are required on every host but Cloudflare, which leaves them out by saying so", () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/machine-bindings.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          machine: [],
          forgotten: ["STARTS", "LOADED_APPS_LIMIT"],
          cloudflare: [],
          forgottenRefused:
            "The app host is missing STARTS. Every host but Cloudflare binds them; Cloudflare's own Workers set ON_CLOUDFLARE to say it leaves them out on purpose.",
          cloudflareRefused: null,
        });
      }),
    );
  },
);
