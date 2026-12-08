import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { hydratePage, type Live, shownText } from "./split-views-page.ts";

const values = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })));

export const serverViewUpdates = {
  before: values.check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  after: values.check(Schema.isMaxLength(2)),
  openFirst: Schema.Boolean,
};

export const keepsServerView =
  (live: Live, options: { readonly strict?: boolean } = {}) =>
  (
    {
      before,
      after,
      openFirst,
    }: {
      readonly before: ReadonlyArray<number>;
      readonly after: ReadonlyArray<number>;
      readonly openFirst: boolean;
    },
    { setup: html }: { readonly setup: string },
  ) =>
    Effect.gen(function* () {
      const page = yield* Effect.acquireRelease(
        Effect.sync(() => hydratePage(html, options)),
        (page) => Effect.sync(page.unmount),
      );
      const serverView = page.view();
      yield* Effect.promise(page.hydrated);
      const send = (sent: ReadonlyArray<number>) =>
        Effect.forEach(sent, (value) => Effect.promise(() => page.set(live, value)), {
          discard: true,
        });
      if (openFirst) page.open();
      yield* send(before);
      if (!openFirst) page.open();
      page.loadView();
      yield* send(after);
      const last = [...before, ...after].at(-1)!;
      const final = { page: live === "page" ? last : 0, layout: live === "layout" ? last : 0 };
      yield* Effect.promise(() => page.shown(final.page, final.layout));
      const view = page.view();
      expect({
        sameElement: serverView !== null && view === serverView,
        open: view?.open === true,
        shown: view?.querySelector("p")?.textContent ?? null,
        errors: page.errors,
      }).toEqual({
        sameElement: true,
        open: true,
        shown: shownText(final.page, final.layout),
        errors: [],
      });
    });
