import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  eventsOnly,
  everything,
  inOneRequest,
  limitedTo,
  lists,
  listsAndIndexes,
  opens,
  ownerOf,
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
              owner: ownerOf("here"),
              backend: connect("here", everything),
              served: usable.map((audience) => `app_here_${audience}_new`),
              mayAsk: usable.flatMap((audience) => [
                `app_here_${audience}_new`,
                `app_here_${audience}_undeployed`,
              ]),
            },
            {
              owner: ownerOf("here"),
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
              owner: ownerOf("here"),
              backend: connect("here", eventsOnly("app_here_mine_new")),
              served: ["app_here_mine_new"],
              mayAsk: ["app_here_mine_new"],
            },
            {
              owner: ownerOf("here"),
              backend: connect("here", limitedTo("app_here_mine_today", "app_here_mine_both")),
              served: [],
              mayAsk: [],
            },
            {
              owner: ownerOf("settled"),
              backend: connect("settled", everything),
              served: [],
              mayAsk: [],
            },
          ];
          for (const { owner, backend, served, mayAsk } of callers)
            for (const list of Object.values(listsAndIndexes)) {
              const { value, asked } = yield* askedDuring(
                inOneRequest(
                  Effect.flatMap(backend, (backend) =>
                    Effect.andThen(list(backend), servedTo(backend)),
                  ),
                ),
              );
              expect(value).toEqual(served);
              expect(asked.flat().filter((app) => ![owner, ...mayAsk].includes(app))).toEqual([]);
              if (mayAsk.length === 0) expect(asked).toEqual([[owner]]);
            }
        }),
      ),
    { runs: 1 },
  ),
  "no-new-format-apps-lists-no-apps": property(
    {},
    () =>
      withServedApps(({ connect, askedDuring }) =>
        Effect.gen(function* () {
          for (const [method, list] of Object.entries(lists)) {
            const { asked, statements } = yield* askedDuring(
              inOneRequest(Effect.flatMap(connect("settled", everything), list)),
            );
            expect(asked, method).toEqual([[ownerOf("settled")]]);
            expect(statements, method).toHaveLength(1);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-first-deploy-shows-in-the-next-request": property(
    {},
    () =>
      withServedApps(({ connect, deployFirst }) =>
        Effect.gen(function* () {
          const everyList = Effect.forEach(Object.values(listsAndIndexes), (list) =>
            inOneRequest(
              Effect.flatMap(connect("settled", everything), (backend) =>
                Effect.andThen(list(backend), servedTo(backend)),
              ),
            ),
          );
          expect((yield* everyList).flat()).toEqual([]);
          const app = yield* deployFirst("settled");
          for (const served of yield* everyList) expect(served).toEqual([app]);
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
            for (const list of Object.values(listsAndIndexes))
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
          for (const list of Object.values(listsAndIndexes)) {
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
  "a-failed-owner-read-is-asked-again": property(
    {},
    () =>
      withServedApps(({ connect, refuseReads, askedDuring }) =>
        Effect.gen(function* () {
          for (const [method, list] of Object.entries(lists)) {
            const { value, asked } = yield* askedDuring(
              inOneRequest(
                Effect.gen(function* () {
                  const backend = yield* connect("here", everything);
                  refuseReads(1);
                  yield* Effect.exit(list(backend));
                  return yield* servedTo(backend);
                }),
              ),
            );
            expect(value, method).toEqual(usable.map((audience) => `app_here_${audience}_new`));
            expect(asked.slice(0, 2), method).toEqual([[ownerOf("here")], [ownerOf("here")]]);
          }
        }),
      ),
    { runs: 1 },
  ),
});
