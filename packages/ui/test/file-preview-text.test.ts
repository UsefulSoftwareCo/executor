import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { isTextContent } from "@executor-js/sdk/text-content";
import { Effect, Schema } from "effect";
import { previewKind } from "../src/implementation/dashboard/file-preview-kind.ts";
import { formatJson } from "../src/implementation/dashboard/json-text.ts";
import declarations from "./file-preview-text.verifies.ts";

tests(declarations, {
  "text-files-have-a-preview": property(
    {
      tree: Schema.Literals(["text/", "application/", "application/x-", "application/vnd.a+"]),
      subtype: Schema.Literals(["json", "yaml", "toml", "xml", "javascript", "plain", "zip"]),
      parameters: Schema.Literals(["", "; charset=utf-8"]),
    },
    ({ tree, subtype, parameters }) =>
      Effect.sync(() => {
        const contentType = `${tree}${subtype}${parameters}`;
        expect(previewKind(contentType)).toBe(isTextContent(contentType) ? "text" : undefined);
        for (const format of ["json", "yaml", "toml"])
          expect(previewKind(`application/${format}${parameters}`)).toBe("text");
        expect(previewKind("application/octet-stream")).toBeUndefined();
        expect(previewKind("text/markdown")).toBe("markdown");
        expect(previewKind("text/csv")).toBe("csv");
        expect(previewKind("image/svg+xml")).toBe("image");
      }),
  ),
  "json-formatting-keeps-tokens": property(
    { value: Schema.Json, indent: Schema.Literals([0, 1, 4]) },
    ({ value, indent }) =>
      Effect.sync(() => {
        expect(formatJson(JSON.stringify(value, null, indent))).toBe(
          JSON.stringify(value, null, 2),
        );
        expect(formatJson('{"id":12345678901234567890,"a":1.0,"a":"\\u0041 {,}","e":[ ]}')).toBe(
          '{\n  "id": 12345678901234567890,\n  "a": 1.0,\n  "a": "\\u0041 {,}",\n  "e": []\n}',
        );
        expect(formatJson("{a: 1}")).toBeUndefined();
        expect(formatJson(`${"[".repeat(5000)}${"]".repeat(5000)}`)).toBeUndefined();
      }),
  ),
});
