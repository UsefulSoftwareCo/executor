import { expect } from "@effect/vitest";
import { APP_NOT_OPENED, noticeDocument } from "@executor-js/apps-host/contracts/page-notice";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { ResourceDirectory } from "../../server/src/contracts/resource-access.ts";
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
  "the-apps-page-says-what-it-could-not-read": property(
    {},
    () =>
      withServedApps(({ appsPage, inventoryOf, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const read = Effect.flatMap(appsPage("here"), Schema.encodeEffect(ResourceDirectory));
          const deployed = (answer: Effect.Success<typeof read>) =>
            answer.apps
              .filter(({ app }) => app.hostDeployment !== undefined)
              .map(({ app }) => app.id);
          const usual = yield* read;
          expect(Object.keys(usual).toSorted()).toEqual(["accounts", "apps", "pendingApp"]);
          expect(deployed(usual).toSorted()).toEqual(
            usable.map((audience) => `app_here_${audience}_new`),
          );
          const unread = yield* whileTheHostCannotRead(read);
          expect(deployed(unread)).toEqual([]);
          expect(unread.deploymentsUnread).toBe(true);
          expect(unread.apps.map(({ app }) => app.id)).toEqual(usual.apps.map(({ app }) => app.id));
          expect(yield* read).toEqual(usual);
          expect(Object.keys(yield* whileTheHostCannotRead(appsPage("settled")))).not.toContain(
            "deploymentsUnread",
          );
          expect(Object.keys(yield* inventoryOf("here"))).not.toContain("deploymentsUnread");
          expect((yield* whileTheHostCannotRead(inventoryOf("here"))).deploymentsUnread).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "one-app-is-never-guessed-undeployed": property(
    {},
    () =>
      withServedApps(({ shownAs, factsOf, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const running = "app_here_everyone_new";
          const todays = "app_here_everyone_today";
          const unread = { _tag: "Failure", failure: { _tag: "StorageError" } };
          for (const shown of Object.values(shownAs)) {
            const usual = yield* shown(running);
            expect(usual.hostDeployment).toBe(`dpl_new_${running}`);
            expect(yield* whileTheHostCannotRead(Effect.result(shown(running)))).toMatchObject(
              unread,
            );
            expect((yield* whileTheHostCannotRead(shown(todays))).activeVersion).toBe(
              `dpl_${todays}`,
            );
            expect(yield* shown(running)).toEqual(usual);
            expect((yield* shown("app_here_everyone_undeployed")).activeVersion).toBeNull();
          }
          expect(yield* whileTheHostCannotRead(Effect.result(factsOf(running)))).toMatchObject(
            unread,
          );
          expect(yield* whileTheHostCannotRead(factsOf(todays))).toBeUndefined();
        }),
      ),
    { runs: 1 },
  ),
  "no-answer-calls-a-running-app-undeployed": property(
    {},
    () =>
      withServedApps(({ saysDeployed, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const failed = (_tag: string) => ({ _tag: "Failure", failure: { _tag } });
          for (const [read, answer] of Object.entries(saysDeployed)) {
            expect(
              yield* whileTheHostCannotRead(Effect.result(answer("app_here_everyone_new"))),
              read,
            ).toMatchObject(failed("StorageError"));
            expect(
              yield* Effect.result(answer("app_here_everyone_undeployed")),
              read,
            ).toMatchObject(
              failed(read === "its tools by version" ? "VersionNotFound" : "AppNotDeployed"),
            );
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-failed-read-stops-no-work": property(
    {},
    () =>
      withServedApps(({ appToWorkWith, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const running = "app_here_everyone_new";
          expect((yield* appToWorkWith(running)).hostDeployment).toBe(`dpl_new_${running}`);
          expect(
            yield* whileTheHostCannotRead(Effect.result(appToWorkWith(running))),
          ).toMatchObject({ _tag: "Success", success: { id: running } });
          expect(
            yield* whileTheHostCannotRead(Effect.result(appToWorkWith("app_here_hidden_new"))),
          ).toMatchObject({ _tag: "Failure", failure: { _tag: "OrganizationForbidden" } });
        }),
      ),
    { runs: 1 },
  ),
  "a-failed-read-stops-no-sign-in": property(
    {},
    () =>
      withServedApps(({ signInReturn, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const signedIn = signInReturn("app_here_everyone_new");
          const usual = { status: 200, text: "today's page" };
          expect(yield* signedIn).toEqual(usual);
          expect(yield* whileTheHostCannotRead(signedIn)).toEqual(usual);
        }),
      ),
    { runs: 1 },
  ),
  "a-page-says-to-try-again": property(
    {},
    () =>
      withServedApps(({ appPage, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const todays = { status: 200, text: "today's page" };
          const unread = yield* whileTheHostCannotRead(appPage("app_here_everyone_new", "program"));
          expect(unread).toEqual({
            status: 503,
            text: "This app can't be opened right now. Try again in a moment.",
          });
          expect(yield* whileTheHostCannotRead(appPage("app_here_everyone_today"))).toEqual(todays);
          expect((yield* appPage("app_here_everyone_new")).text).toBe("sign in");
          expect(yield* appPage("app_here_everyone_undeployed")).toEqual(todays);
        }),
      ),
    { runs: 1 },
  ),
  "a-person-keeps-the-page-that-says-to-try-again": property(
    {},
    () =>
      withServedApps(({ appPage, whileTheHostCannotRead }) =>
        Effect.gen(function* () {
          const unread = yield* whileTheHostCannotRead(appPage("app_here_everyone_new", "person"));
          expect(unread).toEqual({ status: 503, text: noticeDocument(APP_NOT_OPENED) });
          expect(unread.text).toContain("This app couldn’t be opened");
          expect(unread.text).toContain("Try again in a moment.");
        }),
      ),
    { runs: 1 },
  ),
});
