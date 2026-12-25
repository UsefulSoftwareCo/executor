import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  eventsOnly,
  everything,
  inOneRequest,
  limitedTo,
  lists,
  opens,
  servedTo,
  withServedApps,
} from "../testing/served-apps.ts";
import declarations from "./served-apps.verifies.ts";

const usable = ["everyone", "mine", "team"];

tests(declarations, {
  "lists-read-only-the-callers-apps": property(
    {},
    () =>
      withServedApps(({ connect, askedDuring }) =>
        Effect.gen(function* () {
          const callers = [
            {
              backend: connect("here", everything),
              served: usable.map((audience) => `app_here_${audience}_new`),
              mayAsk: usable.flatMap((audience) => [
                `app_here_${audience}_new`,
                `app_here_${audience}_undeployed`,
              ]),
            },
            {
              backend: connect(
                "here",
                limitedTo(
                  "app_here_mine_new",
                  "app_here_mine_today",
                  "app_here_mine_both",
                  "app_here_mine_undeployed",
                  "app_here_hidden_new",
                  "app_elsewhere_everyone_new",
                ),
              ),
              served: ["app_here_mine_new"],
              mayAsk: ["app_here_mine_new", "app_here_mine_undeployed"],
            },
            {
              backend: connect("here", eventsOnly("app_here_mine_new")),
              served: ["app_here_mine_new"],
              mayAsk: ["app_here_mine_new"],
            },
            { backend: connect("settled", everything), served: [], mayAsk: [] },
          ];
          for (const { backend, served, mayAsk } of callers)
            for (const list of Object.values(lists)) {
              const { value, asked } = yield* askedDuring(
                inOneRequest(
                  Effect.flatMap(backend, (backend) =>
                    Effect.andThen(list(backend), servedTo(backend)),
                  ),
                ),
              );
              expect(value).toEqual(served);
              expect(asked.flat().filter((app) => !mayAsk.includes(app))).toEqual([]);
              if (mayAsk.length === 0) expect(asked).toEqual([]);
            }
        }),
      ),
    { runs: 1 },
  ),
  "a-list-opens-no-other-app": property(
    {},
    () =>
      withServedApps(({ connect }) =>
        Effect.gen(function* () {
          const others = {
            app_elsewhere_everyone_new: "AppNotFound",
            app_nowhere: "AppNotFound",
            app_here_private_new: "OrganizationForbidden",
            app_here_hidden_new: "OrganizationForbidden",
          };
          const grants = [everything, limitedTo("app_here_mine_new", ...Object.keys(others))];
          for (const grant of grants)
            for (const list of Object.values(lists))
              for (const [name, open] of Object.entries(opens))
                for (const [app, refusal] of Object.entries(others)) {
                  const opened = inOneRequest(
                    Effect.gen(function* () {
                      yield* list(yield* connect("here", grant));
                      const backend = yield* connect("here", grant);
                      return yield* Effect.result(open(backend, app));
                    }),
                  );
                  expect(yield* opened, `${name} ${app}`).toMatchObject({
                    _tag: "Failure",
                    failure: { _tag: refusal },
                  });
                }
        }),
      ),
    { runs: 1 },
  ),
  "a-failed-read-is-asked-again": property(
    {},
    () =>
      withServedApps(({ connect, refuseReads }) =>
        Effect.gen(function* () {
          const served = usable.map((audience) => `app_here_${audience}_new`);
          for (const list of Object.values(lists)) {
            const afterAFailure = Effect.gen(function* () {
              const backend = yield* connect("here", everything);
              refuseReads(1);
              yield* Effect.exit(list(backend));
              return yield* servedTo(backend);
            });
            expect(yield* inOneRequest(afterAFailure)).toEqual(served);
            const atOnce = Effect.gen(function* () {
              const backend = yield* connect("here", everything);
              return yield* Effect.all([servedTo(backend), list(backend), servedTo(backend)], {
                concurrency: "unbounded",
              });
            });
            const [first, , last] = yield* inOneRequest(atOnce);
            expect([first, last]).toEqual([served, served]);
          }
        }),
      ),
    { runs: 1 },
  ),
});
