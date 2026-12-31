import * as Cloudflare from "alchemy/Cloudflare";
import { RuntimeContext } from "alchemy";
import { Effect, Schema } from "effect";
import { lateDeliveries } from "../implementation/webhook-retry.ts";
import { NativeFetcher } from "../implementation/native-fetcher.ts";
import { selfBinding } from "./background-jobs.ts";

export const cloudLateDeliveries = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  return lateDeliveries({
    submit: (work) =>
      Effect.flatMap(Cloudflare.WorkerExecutionContext, (execution) =>
        execution.waitUntil(work).pipe(Effect.provide(RuntimeContext.phantom)),
      ),
    send: async (url, request) => {
      const self = Schema.decodeUnknownSync(NativeFetcher)(environment[selfBinding]);
      const response = await self.fetch(url, request);
      await response.body?.cancel();
      return response;
    },
  });
});
