import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("cookies an app sets", (it) => {
  it.effect(
    "reach the browser for the app's own address only, never a parent domain, and never under a name the host keeps for its own app sessions",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/host-only-cookies.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          cookies: ["a=1; Path=/; HttpOnly", "b=2; Path=/; Secure", "c=3; Path=/"],
          status: 201,
          body: "body",
          other: "kept",
          sameObjectWithoutDomain: true,
          valueKeepsDomainText: "note=Domain=x; Path=/",
          reservedDropped: ["executor_apps_theme=dark; Path=/", "my_executor_app=1; Path=/"],
        });
      }),
  );
});
