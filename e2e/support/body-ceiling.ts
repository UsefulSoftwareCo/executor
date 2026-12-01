import { Effect, Schema } from "effect";
import { rawUpload, type RawUpload } from "./raw-stream.ts";

export const ceilingSizesMiB = [32, 64, 96, 100, 128, 256];

const Counted = Schema.Struct({ bytes: Schema.Number, fnv1a: Schema.String });
const AppFailed = Schema.Struct({
  error: Schema.Struct({ message: Schema.String, type: Schema.Literal("app_read_failed") }),
});
const Tagged = Schema.Struct({ _tag: Schema.String });

const parsed = (body: string) => {
  const value = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(body);
  return value._tag === "Some" ? value.value : undefined;
};

const header = (upload: RawUpload, name: string) => {
  const value = upload.headers[name];
  return value === undefined ? null : Array.isArray(value) ? value.join(", ") : String(value);
};

export const whoAnswered = (upload: RawUpload) => {
  const json = parsed(upload.body);
  if (upload.status === null) return "no answer: the connection failed";
  if (Schema.is(Counted)(json))
    return json.bytes === upload.sentBytes && json.fnv1a === upload.expectedFnv1a
      ? "the app: read the whole body"
      : "the app: read a different body";
  if (Schema.is(AppFailed)(json)) return "the app: its read of the body failed";
  if (Schema.is(Tagged)(json)) return `Executor: ${json._tag}`;
  if ((header(upload, "server") ?? "").toLowerCase().includes("cloudflare") && json === undefined)
    return "Cloudflare's edge";
  return "unclassified";
};

export const probeCeiling = (url: string, key: string, headers: Record<string, string> = {}) =>
  Effect.forEach(ceilingSizesMiB, (mib) =>
    Effect.map(
      rawUpload(url, mib * 1024 * 1024, { authorization: `Bearer ${key}`, ...headers }),
      (upload) => ({
        mib,
        who: whoAnswered(upload),
        status: upload.status,
        ms: upload.ms,
        sentBytes: upload.sentBytes,
        expectedFnv1a: upload.expectedFnv1a,
        body: upload.body.slice(0, 600),
        error: upload.error,
        server: header(upload, "server"),
        contentType: header(upload, "content-type"),
        cfRay: header(upload, "cf-ray"),
        appsHostError: header(upload, "x-apps-host-error"),
      }),
    ),
  );
