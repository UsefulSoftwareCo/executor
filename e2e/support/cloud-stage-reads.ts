import { Config, Effect, Redacted, Schema } from "effect";
import { driver } from "./platform.ts";

const Envelope = Schema.Struct({ success: Schema.Boolean, result: Schema.Unknown });
const Scripts = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
);
const Bindings = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    type: Schema.String,
    bucket_name: Schema.optional(Schema.String),
  }),
);
const Objects = Schema.Array(Schema.Struct({ key: Schema.String }));
const Events = Schema.Struct({
  events: Schema.optional(
    Schema.Struct({
      events: Schema.Array(
        Schema.Struct({
          timestamp: Schema.Number,
          $metadata: Schema.optional(Schema.Struct({ message: Schema.optional(Schema.String) })),
        }),
      ),
    }),
  ),
});

export const stageOfAddress = (address: string) => {
  const label = new URL(address).hostname.split(".").find((part) => /^e2e-[a-z0-9]+$/u.test(part));
  return label === undefined ? undefined : `test-${label}`;
};

export const cloudStageReads = (stage: string) =>
  Effect.gen(function* () {
    const account = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");
    const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
    const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}`;
    const cloudflare = <S extends Schema.Top>(
      label: string,
      schema: S,
      path: string,
      init?: RequestInit,
    ) =>
      driver(label, () =>
        fetch(`${base}${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${Redacted.value(token)}`,
            "content-type": "application/json",
          },
        }).then((response) => response.json()),
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Envelope)),
        Effect.filterOrFail(
          (envelope) => envelope.success,
          () => new Error(`${label}: Cloudflare refused the read`),
        ),
        Effect.flatMap((envelope) => Schema.decodeUnknownEffect(schema)(envelope.result)),
      );
    const scripts = yield* cloudflare("List the stage's Workers", Scripts, "/workers/scripts");
    const tag = `alchemy:stage:${stage}`;
    const ofStage = scripts.filter((script) => (script.tags ?? []).includes(tag));
    const named = (part: string) => {
      const found = ofStage.find((script) => script.id.includes(part));
      return found === undefined
        ? Effect.fail(new Error(`The stage ${stage} has no Worker named like ${part}`))
        : Effect.succeed(found.id);
    };
    const capabilities = yield* named("appscapab");
    const settings = yield* cloudflare(
      "Read the capabilities Worker's bindings",
      Schema.Struct({ bindings: Bindings }),
      `/workers/scripts/${encodeURIComponent(capabilities)}/settings`,
    );
    const bindings = settings.bindings;
    const files = bindings.find((binding) => binding.name === "FILES")?.bucket_name;
    if (files === undefined)
      return yield* Effect.fail(new Error("The capabilities Worker has no FILES bucket"));
    const appsHost = yield* named("appshost");
    const objects = (prefix: string) =>
      cloudflare(
        `List ${prefix} in the files bucket`,
        Objects,
        `/r2/buckets/${encodeURIComponent(files)}/objects?prefix=${encodeURIComponent(prefix)}&per_page=1000`,
      ).pipe(Effect.map((listed) => listed.map((object) => object.key)));
    const logs = (from: number, to: number, text: string) =>
      cloudflare(
        `Read the app host's logs including ${text}`,
        Events,
        "/workers/observability/telemetry/query",
        {
          method: "POST",
          body: JSON.stringify({
            queryId: "e2e-cloud-stage-reads",
            timeframe: { from, to },
            view: "events",
            limit: 200,
            parameters: {
              filters: [
                { key: "$workers.scriptName", operation: "eq", type: "string", value: appsHost },
                { key: "$metadata.message", operation: "includes", type: "string", value: text },
              ],
            },
          }),
        },
      ).pipe(
        Effect.map((found) =>
          (found.events?.events ?? []).map((event) => ({
            at: event.timestamp,
            message: event.$metadata?.message ?? "",
          })),
        ),
      );
    return { files, appsHost, objects, logs };
  });
