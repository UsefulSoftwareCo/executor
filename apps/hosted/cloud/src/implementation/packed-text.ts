import { Buffer } from "node:buffer";
import { gunzipSync, gzipSync } from "node:zlib";
import { Effect, Schema } from "effect";

const Texts = Schema.Record(Schema.String, Schema.String);
const TextsJson = Schema.fromJsonString(Texts);

export const packTexts = (texts: typeof Texts.Type) => ({
  gzip: gzipSync(Schema.encodeSync(TextsJson)(texts), { level: 9 }).toString("base64"),
});

export const packedTexts = (packed: ReturnType<typeof packTexts>) => {
  let kept: typeof Texts.Type | undefined;
  return Effect.sync(
    () =>
      (kept ??= Schema.decodeUnknownSync(TextsJson)(
        new TextDecoder().decode(gunzipSync(Buffer.from(packed.gzip, "base64"))),
      )),
  );
};
