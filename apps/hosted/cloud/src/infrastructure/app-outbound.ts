import * as Cloudflare from "alchemy/Cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Random } from "alchemy";
import { Cause, Effect, Option, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { recordRoute } from "@executor-js/telemetry";
import type { Fetcher } from "@cloudflare/workers-types";
import {
  credentialFetch,
  credentialKey,
  HostApiCheck,
  outboundGroupHeader,
  remoteSessionKey,
  type SharedClientRequest,
} from "@executor-js/sdk/workerd";
import { type AppEgressFailed, answerFor, egressFailure } from "../implementation/app-egress.ts";
import { type RelayObjects, relayed, relayScript } from "../implementation/app-outbound-relay.ts";
import {
  appOutboundRoutes,
  type Sent,
  type Transport,
  withoutGroup,
} from "../implementation/app-outbound-routes.ts";
import {
  shareReports,
  takeYouTubeShare,
  type YouTubeShareCounted,
  type YouTubeShareObjects,
  youTubeShareScript,
} from "../implementation/youtube-share.ts";
import {
  YouTubeShareMode,
  youTubeShareChoice,
  youTubeShareSetting,
} from "../contracts/youtube-share.ts";
import { doLocationHintFromEnv } from "./location-hint.ts";
import { cloudSentry, reportCloudFailure } from "../implementation/error-reporting.ts";
import { platformObservability } from "./telemetry.ts";

export const AppOutbound = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return yield* Cloudflare.Worker.ref("AppOutbound");
  return yield* Cloudflare.Worker("AppOutbound", {
    workersDev: false,
    compatibility: {
      date: "2026-09-08",
      flags: ["global_fetch_strictly_public", "no_brotli_content_encoding"],
    },
    script: `export default {
      fetch(request) { return fetch(request); }
    };`,
    ...(yield* platformObservability),
  });
});

export const AppOutboundRelay = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return yield* Cloudflare.Worker.ref("AppOutboundRelay");
  return yield* Cloudflare.Worker("AppOutboundRelay", {
    workersDev: false,
    compatibility: {
      date: "2026-09-08",
      flags: ["global_fetch_strictly_public", "no_brotli_content_encoding"],
    },
    script: relayScript,
    env: { AppOutboundRelay: Cloudflare.DurableObject("AppOutboundRelay") },
    ...(yield* platformObservability),
  });
});

export const YouTubeShare = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return yield* Cloudflare.Worker.ref("YouTubeShare");
  return yield* Cloudflare.Worker("YouTubeShare", {
    workersDev: false,
    compatibility: { date: "2026-09-08" },
    script: youTubeShareScript,
    env: { YouTubeShare: Cloudflare.DurableObject("YouTubeShare") },
    ...(yield* platformObservability),
  });
});

export const appOutboundBindings = Effect.gen(function* () {
  return {
    APPS_PRIVATE_FETCH: (yield* AlchemyContext).dev,
    [youTubeShareSetting]: yield* youTubeShareChoice,
  };
});

const OutboundProps = Schema.Struct({
  appOutbound: Schema.NonEmptyString,
  hostApi: Schema.optionalKey(HostApiCheck),
});
interface Network {
  fetch(request: Request, options?: { readonly signal: AbortSignal }): Promise<Response>;
}
const NativeNetwork = Schema.declare(
  (value): value is Network =>
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function",
);
const NativeRelayObjects = Schema.declare(
  (value): value is RelayObjects =>
    typeof value === "object" &&
    value !== null &&
    "idFromName" in value &&
    typeof value.idFromName === "function" &&
    "get" in value &&
    typeof value.get === "function",
);

const NativeShareObjects = Schema.declare(
  (value): value is YouTubeShareObjects =>
    typeof value === "object" &&
    value !== null &&
    "idFromName" in value &&
    typeof value.idFromName === "function" &&
    "get" in value &&
    typeof value.get === "function",
);

const routes = appOutboundRoutes();

const credentialKeyId = "AppCredentialKey";

type Loopback = (options: { readonly props: typeof OutboundProps.Type }) => Fetcher;
const LoopbackExport = Schema.declare((value): value is Loopback => typeof value === "function");
const Exports = Schema.Struct({
  exports: Schema.Struct({ default: LoopbackExport }),
});

export const appCredentialOutbound = Effect.gen(function* () {
  const network = yield* AppOutbound;
  const relay = yield* AppOutboundRelay;
  const share = yield* YouTubeShare;
  const worker = yield* Cloudflare.Worker;
  yield* worker.bind`${network}`({
    bindings: [{ type: "service", name: "AppOutbound", service: network.workerName }],
  });
  yield* worker.bind`${relay}`({
    bindings: [
      {
        type: "durable_object_namespace",
        name: "AppOutboundRelay",
        className: "AppOutboundRelay",
        scriptName: relay.workerName,
      },
    ],
  });
  yield* worker.bind`${share}`({
    bindings: [
      {
        type: "durable_object_namespace",
        name: "YouTubeShare",
        className: "YouTubeShare",
        scriptName: share.workerName,
      },
    ],
  });
  const environment = yield* Cloudflare.WorkerEnvironment;
  const secret = yield* (yield* Random(credentialKeyId)).text;
  let derivedKey: { readonly secret: string; readonly key: CryptoKey } | undefined;
  let derivedSessionKey: { readonly secret: string; readonly key: string } | undefined;
  const key = Effect.suspend(() =>
    secret.pipe(
      Effect.flatMap((value) => {
        const raw = Redacted.value(value);
        if (derivedKey !== undefined && derivedKey.secret === raw)
          return Effect.succeed(derivedKey.key);
        return credentialKey(raw).pipe(
          Effect.tap((built) =>
            Effect.sync(() => {
              derivedKey = { secret: raw, key: built };
            }),
          ),
        );
      }),
    ),
  );
  const sessionKey = Effect.suspend(() =>
    secret.pipe(
      Effect.flatMap((value) => {
        const raw = Redacted.value(value);
        if (derivedSessionKey !== undefined && derivedSessionKey.secret === raw)
          return Effect.succeed(derivedSessionKey.key);
        return remoteSessionKey(raw).pipe(
          Effect.tap((built) =>
            Effect.sync(() => {
              derivedSessionKey = { secret: raw, key: built };
            }),
          ),
        );
      }),
    ),
  );
  const reportErrors = yield* cloudSentry;
  const report = (failure: AppEgressFailed) =>
    reportCloudFailure(Cause.fail(failure)).pipe(reportErrors, Effect.scoped);
  const reportUncounted = shareReports((error) =>
    Effect.runPromise(report(egressFailure("share", error))),
  );
  const loopback = Effect.promise(() => import("cloudflare:workers")).pipe(
    Effect.flatMap((module) => Schema.decodeUnknownEffect(Exports)(module)),
    Effect.map(({ exports }) => exports),
    Effect.orDie,
  );
  let cachedBindings:
    | {
        readonly transport: Transport;
        readonly privateFetch: boolean;
        readonly share: {
          readonly mode: YouTubeShareMode;
          readonly objects: YouTubeShareObjects | undefined;
          readonly locationHint: string | undefined;
        };
      }
    | undefined;
  const resolveBindings = Effect.suspend(() => {
    if (cachedBindings !== undefined) return Effect.succeed(cachedBindings);
    return Effect.gen(function* () {
      const network = yield* Schema.decodeUnknownEffect(NativeNetwork)(
        environment.AppOutbound,
      ).pipe(Effect.orDie);
      const relay = yield* Schema.decodeUnknownEffect(NativeRelayObjects)(
        environment.AppOutboundRelay,
      ).pipe(Effect.orDie);
      const privateFetch = yield* Schema.decodeUnknownEffect(Schema.Boolean)(
        environment.APPS_PRIVATE_FETCH,
      ).pipe(Effect.orDie);
      cachedBindings = {
        transport: {
          direct: (request, options) => network.fetch(request, options),
          relay: (slot, request) => relayed(relay, slot, request),
        },
        privateFetch,
        share: {
          mode: Option.getOrElse(
            Schema.decodeUnknownOption(YouTubeShareMode)(environment[youTubeShareSetting]),
            () => "off" as const,
          ),
          objects: Option.getOrUndefined(
            Schema.decodeUnknownOption(NativeShareObjects)(environment.YouTubeShare),
          ),
          locationHint: doLocationHintFromEnv(environment)?.locationHint,
        },
      };
      return cachedBindings;
    });
  });
  return {
    key,
    remoteSessionKey: sessionKey,
    outboundGroup: (group: string) =>
      Effect.acquireRelease(
        Effect.sync(() => routes.hold(group)),
        (release) => Effect.sync(release),
      ).pipe(Effect.asVoid),
    outbound: loopback.pipe(
      Effect.map(
        (exports) => (app: string, hostApi: HostApiCheck | undefined) =>
          exports.default({
            props: hostApi === undefined ? { appOutbound: app } : { appOutbound: app, hostApi },
          }),
      ),
    ),
    serve: <E, R>(
      handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ): Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      E,
      R | HttpServerRequest.HttpServerRequest | Cloudflare.WorkerExecutionContext
    > =>
      Effect.gen(function* () {
        const execution = yield* Cloudflare.WorkerExecutionContext;
        const props = Schema.decodeUnknownOption(OutboundProps)(execution.raw.props);
        if (props._tag === "None") return yield* handler;
        yield* recordRoute("/:upstream");
        yield* Effect.annotateCurrentSpan("executor.app.id", props.value.appOutbound);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const received = request.source;
        if (!(received instanceof Request))
          return yield* Effect.die("App request is not a Request");
        const group = received.headers.get(outboundGroupHeader);
        const source = group === null ? received : withoutGroup(received);
        const { transport, privateFetch, share } = yield* resolveBindings;
        const sent: Array<Sent> = [];
        const keepAlive = (ended: Promise<unknown>) => execution.raw.waitUntil(ended);
        let counted: YouTubeShareCounted | undefined;
        const send = (request: Request, shared: SharedClientRequest | undefined) =>
          routes.send(
            group,
            request,
            transport,
            sent,
            keepAlive,
            shared === undefined
              ? undefined
              : () =>
                  takeYouTubeShare(shared, {
                    ...share,
                    now: Date.now(),
                    record: (share) => {
                      counted = {
                        ...share,
                        ...(shared.owner === undefined ? {} : { organization: shared.owner }),
                      };
                    },
                    uncounted: (error) => keepAlive(reportUncounted(error, Date.now())),
                  }),
          );
        const sealing = yield* key;
        let unsent: AppEgressFailed | undefined;
        let challengeOmitted: number | undefined;
        const response = yield* answerFor(
          source.signal,
          () =>
            credentialFetch(source, {
              app: props.value.appOutbound,
              ...(props.value.hostApi === undefined ? {} : { hostApi: props.value.hostApi }),
              key: sealing,
              challengeOmitted: (characters) => {
                challengeOmitted = characters;
              },
              egress: {
                refusePrivateAddresses: !privateFetch,
                selfOrigin: undefined,
                privateOrigins: [],
              },
              send: (request, shared) =>
                send(request, shared).catch((error: unknown) => {
                  if (!source.signal.aborted) unsent = egressFailure("send", error);
                  throw error;
                }),
            }),
          report,
        );
        const last = sent.at(-1);
        if (last !== undefined)
          yield* Effect.annotateCurrentSpan(
            Object.fromEntries(
              Object.entries(last).map(([name, value]) => [`executor.outbound.${name}`, value]),
            ),
          );
        if (challengeOmitted !== undefined)
          yield* Effect.annotateCurrentSpan(
            "executor.outbound.challenge_characters_omitted",
            challengeOmitted,
          );
        if (counted !== undefined)
          yield* Effect.annotateCurrentSpan(
            Object.fromEntries(
              Object.entries(counted).map(([name, value]) => [
                `executor.youtube_share.${name}`,
                value,
              ]),
            ),
          );
        if (unsent !== undefined) yield* report(unsent);
        // external: workerd keeps Response.webSocket only on the native Response. fromWeb's raw option passes through just the body.
        return HttpServerResponse.raw(response, {
          status: response.status,
          statusText: response.statusText,
        });
      }),
  };
});
