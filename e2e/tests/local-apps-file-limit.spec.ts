import { layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { checkLimit } from "../support/new-format-file-limit.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });

layer(TestLive, { excludeTestServices: true })("Local new-format file limit", (it) => {
  it.effect(scenarios.localAppsFileLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const result = yield* checkLimit({
          deploy: (name, files) => send("POST", "/v1/apps/deploy", { owner: "local", name, files }),
          listed: Effect.map(send("GET", "/v1/apps?owner=local"), (reply) =>
            JSON.stringify(reply.body),
          ),
          remove: (deployed) =>
            Effect.flatMap(Schema.decodeUnknownEffect(Deployed)(deployed), ({ app }) =>
              Effect.asVoid(send("DELETE", `/v1/apps/${app.id}`)),
            ),
        });
        yield* evidence.json("file-limit-refusal.json", result.over);
      }),
    ),
  );
});
