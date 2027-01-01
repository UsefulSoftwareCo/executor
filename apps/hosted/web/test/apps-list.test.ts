import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { OrganizationReference } from "@executor-js/hosted-server/organization";
import { Effect, Schema } from "effect";
import { AsyncResult, Atom, AtomRegistry, Hydration } from "effect/reactivity";
import declarations from "./apps-list.verifies.ts";
import { apiFetchAtom, appsWaitingForSetupAtom } from "./server-contracts.ts";

const registry = (fetch: typeof globalThis.fetch) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({ initialValues: [Atom.initialValue(apiFetchAtom, fetch)] }),
    ),
    (made) => Effect.sync(() => made.dispose()),
  );

tests(declarations, {
  "setup-travels-with-the-page": property(
    {},
    () =>
      Effect.gen(function* () {
        const waiting = appsWaitingForSetupAtom(
          Schema.decodeUnknownSync(OrganizationReference)("example-team"),
        );
        const answer = {
          apps: [{ app: "app_notes", message: "Choose a tracker", settings: ["TRACKER"] }],
        };
        const server = yield* registry(() => Promise.resolve(Response.json(answer)));
        server.mount(waiting);
        const drawn = yield* AtomRegistry.getResult(server, waiting);
        const asked: Array<string> = [];
        const browser = yield* registry((input) => {
          asked.push(String(input));
          return new Promise(() => {});
        });
        Hydration.hydrate(browser, Hydration.dehydrate(server));
        browser.mount(waiting);
        const first = browser.get(waiting);
        expect(drawn.apps.map((entry) => entry.app)).toEqual(["app_notes"]);
        expect(AsyncResult.isSuccess(first) && !first.waiting && first.value).toEqual(drawn);
        yield* Effect.yieldNow;
        expect(asked).toEqual([]);
      }),
    { runs: 1 },
  ),
});
