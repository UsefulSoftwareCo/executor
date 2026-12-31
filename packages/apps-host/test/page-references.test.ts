import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { unsharedReferences } from "../src/node/page-serve.ts";
import declarations from "./page-references.verifies.ts";

const quote = Schema.Literals(["", '"', "'"]);
const space = Schema.Literals(["", " ", "\n  "]);
const name = Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u));

tests(declarations, {
  "stylesheet-files-named": property(
    {
      attribute: quote,
      images: Schema.Array(
        Schema.Struct({
          name,
          quote,
          before: space,
          after: space,
          keyword: Schema.Literals(["url", "URL"]),
        }),
      ).check(Schema.isMaxLength(6)),
    },
    ({ attribute, images }) =>
      Effect.sync(() => {
        const encode = (text: string) => new TextEncoder().encode(text);
        const rules = images.map(
          (image, index) =>
            `.i${index} { background: ${image.keyword}(${image.before}${image.quote}../images/${image.name}.png${image.quote}${image.after}) }`,
        );
        const elsewhere = `.e { background: url(data:image/png;base64,AA==), url("https://example.com/images/unused-file.png"), url(#mark), url() }`;
        const named = [...new Set(images.map((image) => `images/${image.name}.png`))];
        const unshared = unsharedReferences(
          ["index.html", "styles/main.css", "images/unused-file.png", ...named],
          [
            {
              path: "index.html",
              bytes: encode(
                `<link rel="stylesheet" href=${attribute}/styles/main.css${attribute}>`,
              ),
            },
            { path: "styles/main.css", bytes: encode([elsewhere, ...rules].join("\n")) },
          ],
          ["/"],
        );
        expect(unshared.map((each) => each.file)).toEqual(["styles/main.css", ...named]);
        expect(new Set(unshared.map((each) => each.document))).toEqual(new Set(["index.html"]));
      }),
    { runs: 200 },
  ),
});
