import { Config, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ServiceCallFailed } from "../contracts/deploy.ts";

const api = "https://api.cloudflare.com/client/v4";

const credentials = Effect.gen(function* () {
  return {
    account: yield* Config.NonEmptyString("CLOUDFLARE_ACCOUNT_ID"),
    token: yield* Config.Redacted("CLOUDFLARE_API_TOKEN"),
  };
}).pipe(
  Effect.mapError(
    () =>
      new ServiceCallFailed({
        service: "Cloudflare",
        message: "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required",
      }),
  ),
);

const failed = (what: string) => (cause: unknown) =>
  new ServiceCallFailed({
    service: "Cloudflare",
    message: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const send = (what: string, build: (account: string) => HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const { account, token } = yield* credentials;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(build(account).pipe(HttpClientRequest.bearerToken(Redacted.value(token))))
      .pipe(Effect.mapError(failed(what)));
    return response;
  });

export const getObject = (bucket: string, key: string) =>
  Effect.gen(function* () {
    const what = `reading ${bucket}/${key}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.get(
        `${api}/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`,
      ),
    );
    if (response.status === 404) return undefined;
    if (response.status !== 200) return yield* failed(what)(`HTTP ${response.status}`);
    return yield* response.text.pipe(Effect.mapError(failed(what)));
  });

export const putObject = (bucket: string, key: string, body: string) =>
  Effect.gen(function* () {
    const what = `writing ${bucket}/${key}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.put(
        `${api}/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`,
      ).pipe(HttpClientRequest.bodyText(body, "application/json")),
    );
    if (response.status !== 200) return yield* failed(what)(`HTTP ${response.status}`);
  });

const ObjectPage = Schema.Struct({
  result: Schema.Array(Schema.Struct({ key: Schema.String })),
  result_info: Schema.optionalKey(
    Schema.Struct({
      cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
      is_truncated: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

export const listObjects = (bucket: string, prefix: string) =>
  Effect.gen(function* () {
    const what = `listing ${bucket}/${prefix}`;
    const keys: Array<string> = [];
    let cursor: string | undefined;
    for (;;) {
      const page = cursor;
      const response = yield* send(what, (account) =>
        HttpClientRequest.get(`${api}/accounts/${account}/r2/buckets/${bucket}/objects`).pipe(
          HttpClientRequest.setUrlParams({
            prefix,
            per_page: "1000",
            ...(page === undefined ? {} : { cursor: page }),
          }),
        ),
      );
      if (response.status !== 200) return yield* failed(what)(`HTTP ${response.status}`);
      const body = yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ObjectPage)),
        Effect.mapError(failed(what)),
      );
      keys.push(...body.result.map((object) => object.key));
      const next = body.result_info?.cursor ?? undefined;
      if (body.result_info?.is_truncated !== true || next === undefined || next === "") return keys;
      cursor = next;
    }
  });

export const deleteObject = (bucket: string, key: string) =>
  Effect.gen(function* () {
    const what = `deleting ${bucket}/${key}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.delete(
        `${api}/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`,
      ),
    );
    if (response.status !== 200 && response.status !== 204)
      return yield* failed(what)(`HTTP ${response.status}`);
  });

const Deployments = Schema.Struct({
  result: Schema.Struct({
    deployments: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        created_on: Schema.String,
        versions: Schema.Array(
          Schema.Struct({ version_id: Schema.String, percentage: Schema.Number }),
        ),
      }),
    ),
  }),
});

export const activeVersion = (script: string) =>
  Effect.gen(function* () {
    const what = `reading the deployments of ${script}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.get(`${api}/accounts/${account}/workers/scripts/${script}/deployments`),
    );
    if (response.status !== 200) return yield* failed(what)(`HTTP ${response.status}`);
    const body = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Deployments)),
      Effect.mapError(failed(what)),
    );
    const latest = body.result.deployments
      .toSorted((a, b) => b.created_on.localeCompare(a.created_on))
      .at(0);
    const full = latest?.versions.find((version) => version.percentage === 100);
    if (full === undefined)
      return yield* failed(what)("no deployment serves one version to all traffic");
    return full.version_id;
  });

const VersionDetail = Schema.Struct({
  result: Schema.Struct({
    resources: Schema.Struct({
      bindings: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
    }),
  }),
});

export const versionBindings = (script: string, version: string) =>
  Effect.gen(function* () {
    const what = `reading version ${version} of ${script}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.get(
        `${api}/accounts/${account}/workers/scripts/${script}/versions/${version}`,
      ),
    );
    if (response.status !== 200) return yield* failed(what)(`HTTP ${response.status}`);
    const body = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(VersionDetail)),
      Effect.mapError(failed(what)),
    );
    return body.result.resources.bindings;
  });

const UploadedVersion = Schema.Struct({
  success: Schema.Boolean,
  errors: Schema.Array(Schema.Struct({ code: Schema.Number, message: Schema.String })),
  result: Schema.NullOr(Schema.Struct({ id: Schema.String })),
});

export const uploadVersion = (script: string, form: FormData) =>
  Effect.gen(function* () {
    const what = `uploading a version of ${script}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.post(
        `${api}/accounts/${account}/workers/scripts/${script}/versions?bindings_inherit=strict`,
      ).pipe(HttpClientRequest.bodyFormData(form)),
    );
    const body = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(UploadedVersion)),
      Effect.mapError(failed(what)),
    );
    return body.success && body.result !== null
      ? { accepted: true as const, version: body.result.id }
      : {
          accepted: false as const,
          errors: body.errors.map((error) => `${error.code}: ${error.message}`),
          status: response.status,
        };
  });

export const activateVersion = (script: string, version: string, message: string) =>
  Effect.gen(function* () {
    const what = `activating ${version} on ${script}`;
    const response = yield* send(what, (account) =>
      HttpClientRequest.post(
        `${api}/accounts/${account}/workers/scripts/${script}/deployments?force=true`,
      ).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          strategy: "percentage",
          versions: [{ version_id: version, percentage: 100 }],
          annotations: { "workers/message": message },
        }),
      ),
    );
    if (response.status !== 200) {
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      return yield* failed(what)(`HTTP ${response.status} ${text.slice(0, 300)}`);
    }
  });
