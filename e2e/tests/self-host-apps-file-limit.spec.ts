import { layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { checkLimit } from "../support/new-format-file-limit.ts";

const Deployed = Schema.Struct({ id: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Self-host new-format file limit", (it) => {
  it.effect(scenarios.selfHostAppsFileLimit.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const result = yield* checkLimit({
          deploy: (name, files) =>
            api.request(actors.owner, "POST", `${prefix}/apps/deploy`, { name, files }),
          listed: Effect.map(api.request(actors.owner, "GET", `${prefix}/inventory`), (reply) =>
            JSON.stringify(reply.body),
          ),
          remove: (deployed) =>
            Effect.flatMap(Schema.decodeUnknownEffect(Deployed)(deployed), (app) =>
              Effect.asVoid(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)),
            ),
        });
        yield* evidence.json("file-limit-refusal.json", result.over);
      }),
    ),
  );
});
