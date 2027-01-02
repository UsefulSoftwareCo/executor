import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { OrganizationReference } from "@executor-js/hosted-server/organization";
import { AppId } from "@executor-js/sdk";
import { Cause, Effect, Schema } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import declarations from "./page-errors.verifies.ts";
import {
  apiFetchAtom,
  hostedAppAccountsAtom,
  hostedRunsAtom,
  HostedFailure,
} from "./server-contracts.ts";

type PageError = Cause.Cause.Error<Parameters<typeof HostedFailure>[0]["cause"]>;

const drawn = (cause: Cause.Cause<PageError>) => {
  try {
    return renderToString(createElement(HostedFailure, { cause }));
  } catch (error) {
    return `The page is gone: ${String(error)}`;
  }
};
const organization = Schema.decodeUnknownSync(OrganizationReference)("example-team");
const app = Schema.decodeUnknownSync(AppId)("app_notes");

const general = "Unable to complete this request. Try again.";

const failedRead = <A>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, PageError>>,
  status: number,
  refusal: { readonly _tag: string; readonly message: string },
) =>
  Effect.gen(function* () {
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() =>
        AtomRegistry.make({
          initialValues: [
            Atom.initialValue(apiFetchAtom, () =>
              Promise.resolve(Response.json(refusal, { status })),
            ),
          ],
        }),
      ),
      (made) => Effect.sync(() => made.dispose()),
    );
    registry.mount(atom);
    return yield* AtomRegistry.getResult(registry, atom).pipe(
      Effect.sandbox,
      Effect.flip,
      Effect.map(drawn),
    );
  });

tests(declarations, {
  "an-unknown-error-keeps-the-page": property(
    { _tag: Schema.String.check(Schema.isPattern(/^MadeUp[A-Z][a-z]{1,12}$/u)) },
    ({ _tag }) =>
      Effect.sync(() => {
        for (const tag of [_tag, "ToolBlocked"]) {
          const unknown = Object.assign(new Error("made up"), { _tag: tag });
          expect(drawn(Cause.fail(unknown))).toContain(general);
          expect(drawn(Cause.fail({ _tag: tag, message: "made up" }))).toContain(general);
        }
        const misshapen = { _tag: "AccountCheckRefused", appMessage: { detail: "made up" } };
        expect(drawn(Cause.fail(Object.assign(new Error("made up"), misshapen)))).toContain(
          general,
        );
      }),
  ),
  "app-reads-say-what-happened": property(
    {},
    () =>
      Effect.gen(function* () {
        const runs = yield* failedRead(hostedRunsAtom({ organization, app }), 503, {
          _tag: "AppUnavailable",
          message: "made up",
        });
        expect(runs).toContain("Your data could not load. Try again.");
        const accounts = yield* failedRead(hostedAppAccountsAtom(app), 500, {
          _tag: "SqlError",
          message: "made up",
        });
        expect(accounts).toContain(general);
      }),
    { runs: 1 },
  ),
});
