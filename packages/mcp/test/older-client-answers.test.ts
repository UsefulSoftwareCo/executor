import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { answerWith, sentByApp, through } from "../testing/older-client-answers.ts";
import declarations from "./older-client-answers.verifies.ts";

const later = Schema.Literals(["2025-06-18", "2025-11-25"]);
const Words = Schema.String.check(Schema.isMaxLength(24));
const Link = Schema.Struct({
  uri: Words,
  name: Words,
  title: Schema.optionalKey(Words),
  description: Schema.optionalKey(Words),
  mimeType: Schema.optionalKey(Words),
  size: Schema.optionalKey(Schema.Int),
  annotations: Schema.optionalKey(
    Schema.Struct({ audience: Schema.Tuple([Schema.Literal("user")]) }),
  ),
  _meta: Schema.optionalKey(
    Schema.Struct({
      thumbnail: Schema.Struct({
        type: Schema.Literal("image"),
        mimeType: Schema.Literal("image/png"),
        data: Schema.Literal("aGk="),
        caption: Words,
      }),
    }),
  ),
});
const image = { type: "image", mimeType: "image/png", data: "aGk=" };
const audio = { type: "audio", mimeType: "audio/wav", data: "aGk=" };
const embedded = { type: "resource", resource: { uri: "note://1", text: "hi" } };

tests(declarations, {
  "links-in-data-stay-in-place": property(
    { link: Link, savedBy: Words, route: Schema.Literals(through), later },
    ({ link, savedBy, route, later }) =>
      Effect.gen(function* () {
        const saved = { type: "resource_link", ...link, savedBy };
        const history = (
          found: Schema.Json,
          picture: Schema.Json,
          sound: Schema.Json,
          file: Schema.Json,
        ) => ({
          messages: [
            { id: 1, parts: [found, picture] },
            { id: 2, parts: [sound, file, found] },
          ],
        });
        const value = history(saved, image, audio, embedded);

        expect(yield* answerWith("2025-03-26", value, route)).toEqual({
          value: history(
            saved,
            { type: "image", mimeType: "image/png", contentIndex: 1 },
            { type: "audio", mimeType: "audio/wav", contentIndex: 2 },
            { type: "resource", resource: { uri: "note://1" }, contentIndex: 3 },
          ),
          blocks: [image, audio, embedded],
        });

        expect(yield* answerWith(later, value, route)).toEqual({
          value: history(
            { type: "resource_link", uri: link.uri, name: link.name, contentIndex: 1 },
            { type: "image", mimeType: "image/png", contentIndex: 2 },
            { type: "audio", mimeType: "audio/wav", contentIndex: 3 },
            { type: "resource", resource: { uri: "note://1" }, contentIndex: 4 },
          ),
          blocks: [{ type: "resource_link", ...link }, image, audio, embedded],
        });
      }),
    { runs: 24 },
  ),
  "links-from-apps-arrive-as-text": property(
    { link: Link, later },
    ({ link, later }) =>
      Effect.gen(function* () {
        const block = { type: "resource_link", ...link };
        const older = yield* sentByApp("2025-03-26", block);
        for (const sent of [older.tool, older.prompt]) {
          expect(sent).toEqual([{ type: "text", text: expect.any(String) }]);
          expect(JSON.parse(String(sent[0]?.["text"]))).toEqual(block);
        }
        expect(yield* sentByApp(later, block)).toEqual({ tool: [block], prompt: [block] });
      }),
    { runs: 12 },
  ),
});
