import * as Cloudflare from "alchemy/Cloudflare";
import { RuntimeContext } from "alchemy";
import { Effect, Schema } from "effect";
import type { HttpServerResponse } from "effect/http";
import { heldUntilAnswered, lateDeliveries } from "../implementation/webhook-retry.ts";
import { NativeFetcher } from "../implementation/native-fetcher.ts";
import { selfBinding } from "./background-jobs.ts";

export const cloudLateDeliveries = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  const submit = (work: Effect.Effect<void>) =>
    Effect.flatMap(Cloudflare.WorkerExecutionContext, (execution) =>
      execution.waitUntil(work).pipe(Effect.provide(RuntimeContext.phantom)),
    );
  const late = lateDeliveries({
    submit,
    send: async (url, request) => {
      const self = Schema.decodeUnknownSync(NativeFetcher)(environment[selfBinding]);
      const response = await self.fetch(url, request);
      await response.body?.cancel();
      return response;
    },
  });
  const held = heldUntilAnswered(submit);
  return <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    held(late(handler));
});
