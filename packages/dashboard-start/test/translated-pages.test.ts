import { removeStranger, shownPage, translate } from "./translated-dom.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { createElement } from "react";
import declarations from "./translated-pages.verifies.ts";

const View = Schema.Struct({
  before: Schema.Boolean,
  text: Schema.Boolean,
  after: Schema.Boolean,
  dialog: Schema.Boolean,
});

const view = ({ before, text, after, dialog }: typeof View.Type) =>
  createElement(
    "section",
    null,
    before ? createElement("i", null, "Before") : null,
    text ? "Some text" : null,
    after ? createElement("b", null, "After") : null,
    dialog ? createElement("div", null, "Open ", createElement("button", null, "OK")) : null,
    "Last text",
  );
const shown = ({ before, text, after, dialog }: typeof View.Type) => [
  ...(before ? ["Before"] : []),
  ...(text ? ["Some text"] : []),
  ...(after ? ["After"] : []),
  ...(dialog ? ["Open ", "OK"] : []),
  "Last text",
];

tests(declarations, {
  "keep-working": property(
    {
      views: Schema.Array(View).check(Schema.isMinLength(2), Schema.isMaxLength(6)),
      translator: Schema.Literals([
        "replaces",
        "inserts before, then removes",
        "inserts after, then removes",
      ]),
    },
    ({ views, translator }) =>
      Effect.gen(function* () {
        const { page, show } = yield* Effect.promise(() => shownPage(view(views[0]!)));
        yield* Effect.forEach(views, (next) =>
          Effect.gen(function* () {
            expect(yield* Effect.promise(() => show(view(next)))).toBe("shown");
            expect(page.textContent?.replaceAll(/[[\]]/g, "")).toBe(shown(next).join(""));
            translate(page, translator);
            expect(page.textContent).toBe(
              shown(next)
                .map((text) => `[${text}]`)
                .join(""),
            );
          }),
        );
        expect(removeStranger(page)).toBe("refused");
        expect(yield* Effect.promise(() => show(null))).toBe("shown");
        expect(page.textContent).toBe("");
      }),
  ),
});
