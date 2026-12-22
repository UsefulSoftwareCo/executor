import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Schema } from "effect";
import type { OAuthRenewals as Renewals } from "@executor-js/sdk/core";
import { type RenewalRelays, renewalRelayScript } from "@executor-js/sdk/workerd";
import { platformObservability } from "./telemetry.ts";

export const OAuthRenewals = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return yield* Cloudflare.Worker.ref("OAuthRenewals");
  return yield* Cloudflare.Worker("OAuthRenewals", {
    workersDev: false,
    compatibility: {
      date: "2026-10-01",
      flags: ["global_fetch_strictly_public", "no_brotli_content_encoding"],
    },
    script: renewalRelayScript,
    env: { OAuthRenewals: Cloudflare.DurableObject("OAuthRenewals") },
    ...(yield* platformObservability),
  });
});

const NativeRelays = Schema.declare(
  (value): value is RenewalRelays =>
    typeof value === "object" &&
    value !== null &&
    "idFromName" in value &&
    typeof value.idFromName === "function" &&
    "get" in value &&
    typeof value.get === "function",
);

export const oauthRenewals = Effect.gen(function* () {
  const relay = yield* OAuthRenewals;
  const worker = yield* Cloudflare.Worker;
  yield* worker.bind`${relay}`({
    bindings: [
      {
        type: "durable_object_namespace",
        name: "OAuthRenewals",
        className: "OAuthRenewals",
        scriptName: relay.workerName,
      },
    ],
  });
  const environment = yield* Cloudflare.WorkerEnvironment;
  const relayOf = (id: string) =>
    Schema.decodeUnknownEffect(NativeRelays)(environment.OAuthRenewals).pipe(
      Effect.map((relays) => relays.get(relays.idFromName(id))),
    );
  return {
    sends: false,
    reach: (id) => Effect.flatMap(relayOf(id), (relay) => Effect.tryPromise(() => relay.reach())),
    exchange: ({ id, key, request }) =>
      Effect.flatMap(relayOf(id), (relay) => Effect.tryPromise(() => relay.exchange(key, request))),
    settle: ({ id, kept }) =>
      Effect.flatMap(relayOf(id), (relay) => Effect.tryPromise(() => relay.settle(kept))),
  } satisfies Renewals;
});
