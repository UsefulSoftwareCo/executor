import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { executionResultContent } from "../src/contracts/media.ts";
import declarations from "./media-content.verifies.ts";

tests(declarations, {
  "copy-on-write-and-lifts-media": property(
    {
      label: Schema.String.check(Schema.isMaxLength(24)),
      count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      mediaKind: Schema.Literals(["image", "audio"]),
    },
    ({ label, count, mediaKind }) =>
      Effect.sync(() => {
        const plain = {
          status: "completed",
          execution: {
            ok: true,
            value: {
              items: Array.from({ length: count }, (_, id) => ({ id, type: "note", text: label })),
              nested: { a: true, b: null, fake: { type: mediaKind, data: 123 } },
            },
            toolCalls: [],
          },
          unavailableApps: [],
        };
        const plainResult = executionResultContent(plain, "2025-06-18");
        expect(plainResult.structuredContent).toBe(plain);
        expect(plainResult.content).toEqual([{ type: "text", text: JSON.stringify(plain) }]);

        const mimeType = mediaKind === "image" ? "image/png" : "audio/wav";
        const media = { type: mediaKind, mimeType, data: "YWJj" };
        const withMedia = {
          first: media,
          list: [media, { type: "text", text: label }],
          untouched: { ok: true, count },
        };
        const lifted = executionResultContent(withMedia, "2025-06-18");
        expect(lifted.structuredContent).not.toBe(withMedia);
        expect((lifted.structuredContent as Record<string, unknown>).untouched).toBe(
          withMedia.untouched,
        );
        expect(lifted.structuredContent).toEqual({
          first: { type: mediaKind, mimeType, contentIndex: 1 },
          list: [
            { type: mediaKind, mimeType, contentIndex: 1 },
            { type: "text", text: label },
          ],
          untouched: { ok: true, count },
        });
        expect(lifted.content).toEqual([
          { type: "text", text: JSON.stringify(lifted.structuredContent) },
          media,
        ]);
        expect(withMedia.first).toBe(media);

        const withProto = JSON.parse(
          `{"__proto__":{"safe":true},"img":{"type":"image","mimeType":"image/png","data":"YWJj"}}`,
        );
        const protoResult = executionResultContent(withProto, "2025-06-18");
        const structured = protoResult.structuredContent as Record<string, unknown>;
        expect(Object.prototype.hasOwnProperty.call(structured, "__proto__")).toBe(true);
        expect(Object.getOwnPropertyDescriptor(structured, "__proto__")?.value).toEqual({
          safe: true,
        });
      }),
  ),
});
