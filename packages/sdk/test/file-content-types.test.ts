import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { publicFileContentType } from "../src/contracts/public-files.ts";
import { textFormat } from "../src/contracts/text-content.ts";
import { uploadedFileContentType } from "../src/contracts/upload-content-type.ts";
import { decodeUtf8Text } from "../src/implementation/file-transfer.ts";
import declarations from "./file-content-types.verifies.ts";

const formats = Schema.Literals(["json", "yaml", "toml"]);

const extensionTypes = {
  json: "application/json",
  yml: "application/yaml",
  yaml: "application/yaml",
  toml: "application/toml",
  pdf: "application/pdf",
  md: "text/markdown",
  unknown: "application/octet-stream",
  constructor: "application/octet-stream",
} as const;
const extensions = ["json", "yml", "yaml", "toml", "pdf", "md", "unknown", "constructor"] as const;

tests(declarations, {
  "structured-text-reads-as-text": property(
    {
      format: formats,
      tree: Schema.Literals(["text/", "application/", "text/x-", "application/x-"]),
      parameters: Schema.Literals(["", ";charset=utf-8", " ; charset=utf-8"]),
      upper: Schema.Boolean,
      text: Schema.String.check(Schema.isMaxLength(24)),
    },
    ({ format, tree, parameters, upper, text }) =>
      Effect.sync(() => {
        const name = `${tree}${format}${parameters}`;
        const contentType = upper ? name.toUpperCase() : name;
        const content = new TextDecoder().decode(new TextEncoder().encode(`k${text}`));
        const bytes = new TextEncoder().encode(content);
        expect(textFormat(contentType)).toBe(format);
        expect(decodeUtf8Text(contentType, bytes)).toBe(content);
        expect(decodeUtf8Text(contentType, new Uint8Array([0xff, 0xfe]))).toBeUndefined();
        expect(decodeUtf8Text("application/octet-stream", bytes)).toBeUndefined();
        expect(decodeUtf8Text(`application/${format}-archive`, bytes)).toBeUndefined();
        for (const kept of [
          "text/plain",
          "application/xml",
          "application/javascript",
          "image/svg+xml",
          "application/problem+json",
        ])
          expect(decodeUtf8Text(kept, bytes)).toBe(content);
      }),
  ),
  "upload-type-follows-extension": property(
    {
      folder: Schema.Literals(["", "./", "/tmp/a.b/", "C:\\files\\"]),
      extension: Schema.Literals(extensions),
      upper: Schema.Boolean,
    },
    ({ folder, extension, upper }) =>
      Effect.sync(() => {
        const contentType = extensionTypes[extension];
        const name = upper ? extension.toUpperCase() : extension;
        expect(uploadedFileContentType(`${folder}config.${name}`)).toBe(contentType);
        expect(uploadedFileContentType(`${folder}config`)).toBe("application/octet-stream");
        expect(uploadedFileContentType(`${folder}.${name}`)).toBe("application/octet-stream");
        if (contentType === "application/yaml" || contentType === "application/toml")
          expect(publicFileContentType(`config.${name}`, "text/plain")).toBe("text/plain");
      }),
  ),
});
