import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  listMethods,
  withListsHost,
  type ListsApp,
  type ListsHost,
} from "../testing/undeclared-lists.ts";
import declarations from "./undeclared-lists.verifies.ts";

const plain = { tools: ["look"] };
const prompting = { tools: ["look", "greet"], prompts: true };

const askedForLists = (host: ListsHost, app: ListsApp, member = "ann") =>
  Effect.map(
    host.askedDuring(
      Effect.forEach(listMethods, (method) => host.list(host.as(member), method), {
        discard: true,
      }),
    ),
    ({ asked }) => asked.filter((each) => each.app === app.app).map(({ method }) => method),
  );

const promptsOf = (host: ListsHost, app: ListsApp, member = "ann") =>
  Effect.map(host.list(host.as(member), "prompts/list"), (listed) => listed[app.app]);

tests(declarations, {
  "an-app-that-declares-neither-is-not-asked": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Plain");
          yield* app.deploy(plain);
          expect(yield* askedForLists(host, app)).toEqual([]);
          yield* app.age;
          expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look"]);
          expect(yield* askedForLists(host, app)).toEqual([]);

          const unready = yield* host.install("Not ready at first");
          yield* unready.deployUnready;
          yield* unready.serve(plain);
          yield* unready.settingsChanged;
          expect(yield* unready.description).toMatchObject({ mcp: "unknown" });
          expect(yield* askedForLists(host, unready)).toEqual([]);
        }),
      ),
    { runs: 1 },
  ),
  "a-declared-list-is-asked-as-the-caller": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const prompts = yield* host.install("Prompts");
          yield* prompts.deploy(prompting);
          const resources = yield* host.install("Resources");
          yield* resources.deploy({ ...plain, resources: true });
          const skill = yield* host.install("Skill");
          yield* skill.deploy({ ...plain, skill: true });
          for (const member of ["ann", "bob"]) {
            const asked = (app: ListsApp, method: string) => ({ app: app.app, method, member });
            const as = host.as(member);
            expect(yield* host.askedDuring(host.list(as, "prompts/list"))).toEqual({
              value: { [prompts.app]: [`greeting-for-${member}`] },
              asked: [asked(prompts, "prompts/list")],
            });
            const listed = yield* host.askedDuring(host.list(as, "resources/list"));
            expect(listed.value).toEqual({
              [resources.app]: [`note://${member}`],
              [skill.app]: ["skill://refunds/SKILL.md"],
            });
            expect(listed.asked).toHaveLength(2);
            expect(listed.asked).toEqual(
              expect.arrayContaining([
                asked(resources, "resources/list"),
                asked(skill, "resources/list"),
              ]),
            );
            const templates = yield* host.askedDuring(host.list(as, "resources/templates/list"));
            expect(templates.value).toEqual({ [resources.app]: ["note://archive/{day}"] });
            expect(templates.asked).toHaveLength(2);
          }
        }),
      ),
    { runs: 1 },
  ),
  "an-unknown-declaration-is-asked": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Old");
          yield* app.deploy(plain);
          const { serves: _serves, ...before } = (yield* app.description) as {
            readonly serves: unknown;
          };
          for (const stored of [
            before,
            { ...before, serves: null },
            { ...before, serves: { prompts: false } },
            {},
            null,
          ]) {
            yield* app.describedAs(stored);
            expect(yield* askedForLists(host, app)).toEqual(listMethods);
          }
          yield* app.age;
          expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look"]);
          expect(yield* app.description).toBe(null);
          expect(yield* askedForLists(host, app)).toEqual(listMethods);

          const unready = yield* host.install("Unready");
          yield* unready.deployUnready;
          expect(yield* askedForLists(host, unready)).toEqual(listMethods);
          yield* unready.serve(plain);
          expect(yield* askedForLists(host, unready)).toEqual(listMethods);
        }),
      ),
    { runs: 1 },
  ),
  "a-per-member-app-keeps-its-declaration": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Own account");
          yield* app.deploy({ ...prompting, toolsNeedMember: true });
          for (const listedAgain of [false, true]) {
            if (listedAgain) {
              yield* app.age;
              expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look", "greet"]);
            }
            expect(yield* askedForLists(host, app)).toEqual(["prompts/list"]);
            expect(yield* promptsOf(host, app, "bob")).toEqual(["greeting-for-bob"]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-new-prompt-shows-with-the-new-tools": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const greeting = ["greeting-for-ann"];
          const deployed = yield* host.install("Deployed");
          yield* deployed.deploy(plain);
          expect(yield* promptsOf(host, deployed)).toBeUndefined();
          yield* deployed.deploy(prompting);
          expect(yield* promptsOf(host, deployed)).toEqual(greeting);

          const set = yield* host.install("Set");
          yield* set.deploy(plain);
          yield* set.serve(prompting);
          yield* set.settingsChanged;
          expect(yield* promptsOf(host, set)).toEqual(greeting);

          const restarting = yield* host.install("Restarting");
          yield* restarting.deploy(plain);
          yield* restarting.stop;
          yield* restarting.settingsChanged;
          yield* restarting.serve(prompting);
          expect(yield* promptsOf(host, restarting)).toEqual(greeting);

          const changed = yield* host.install("Changed");
          yield* changed.deploy(plain);
          yield* changed.serve(prompting);
          expect(yield* host.toolNames(host.as("ann"), changed.app)).toEqual(["look"]);
          expect(yield* promptsOf(host, changed)).toBeUndefined();
          yield* changed.age;
          expect(yield* promptsOf(host, changed)).toBeUndefined();
          expect(yield* promptsOf(host, changed)).toEqual(greeting);
          expect(yield* host.toolNames(host.as("ann"), changed.app)).toEqual(["look", "greet"]);
        }),
      ),
    { runs: 1 },
  ),
  "a-forced-relist-stores-the-declaration": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Called early");
          yield* app.deploy(plain);
          yield* app.serve(prompting);
          yield* host.call(host.as("ann"), app.app, "greet");
          expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look", "greet"]);
          expect(yield* askedForLists(host, app)).toEqual(["prompts/list"]);
          expect(yield* promptsOf(host, app)).toEqual(["greeting-for-ann"]);
          yield* app.serve({ tools: ["look", "wave"] });
          yield* host.call(host.as("ann"), app.app, "wave");
          expect(yield* askedForLists(host, app)).toEqual([]);
        }),
      ),
    { runs: 1 },
  ),
  "a-listing-keeps-the-rest-of-the-description": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Described");
          yield* app.deploy(plain);
          const described = {
            ...((yield* app.description) as object),
            accounts: [{ name: "mail", owner: "user" }],
            settings: [{ name: "REGION", secret: false }],
            events: [{ name: "issue.opened" }],
            publicPaths: ["/hooks/*"],
          };
          yield* app.describedAs(described);
          yield* app.serve(prompting);
          const listed = { ...described, serves: { prompts: true, resources: false } };
          yield* app.age;
          expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look"]);
          expect(yield* app.description).toEqual(listed);
          yield* app.serve({ ...plain, tools: ["look", "wave"] });
          yield* host.call(host.as("ann"), app.app, "wave");
          expect(yield* app.description).toEqual(described);
          yield* app.serve(prompting);
          yield* app.settingsChanged;
          expect(yield* app.description).toMatchObject(listed);
        }),
      ),
    { runs: 1 },
  ),
  "an-older-listing-does-not-undo-a-settings-change": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const older = {
            "in the background": (app: ListsApp) =>
              Effect.andThen(app.age, host.toolNames(host.as("ann"), app.app)),
            "for a call": (app: ListsApp) =>
              Effect.exit(host.call(host.as("ann"), app.app, "unknown")),
          };
          for (const [name, listing] of Object.entries(older)) {
            const app = yield* host.install(`Listed ${name}`);
            yield* app.deploy(plain);
            yield* app.whileListed(
              listing(app),
              Effect.gen(function* () {
                yield* app.serve(prompting);
                yield* app.settingsChanged;
                expect(yield* promptsOf(host, app)).toEqual(["greeting-for-ann"]);
              }),
            );
            expect(yield* promptsOf(host, app)).toEqual(["greeting-for-ann"]);
            expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look", "greet"]);
            expect(yield* host.searchedNames(app.app)).toEqual(["greet", "look"]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-late-listing-is-still-stored": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const slow = yield* host.install("Slow to list");
          yield* slow.deploy(plain);
          yield* slow.settingsChanged;
          yield* slow.serve(prompting);
          yield* slow.age;
          const listedInVain = (app: ListsApp) =>
            Effect.gen(function* () {
              yield* app.age;
              yield* app.stop;
              const { asked } = yield* host.askedDuring(host.toolNames(host.as("ann"), app.app));
              expect(asked).toEqual([{ app: app.app, method: "server/discover" }]);
              yield* app.serve(prompting);
            });
          yield* slow.whileListed(host.toolNames(host.as("ann"), slow.app), listedInVain(slow));
          expect(yield* host.toolNames(host.as("ann"), slow.app)).toEqual(["look", "greet"]);
          expect(yield* promptsOf(host, slow)).toEqual(["greeting-for-ann"]);

          const called = yield* host.install("Called while listed");
          yield* called.deploy(plain);
          yield* called.serve(prompting);
          yield* called.whileListed(
            host.call(host.as("ann"), called.app, "greet"),
            listedInVain(called),
          );
          expect(yield* host.toolNames(host.as("ann"), called.app)).toEqual(["look", "greet"]);
        }),
      ),
    { runs: 1 },
  ),
  "skipped-apps-are-relisted-four-at-a-time": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const apps = yield* Effect.forEach(Array.from({ length: 12 }), (_, index) =>
            host.install(`App ${index}`),
          );
          for (const app of apps) {
            yield* app.deploy(plain);
            yield* app.serve(prompting);
            yield* app.age;
          }
          const atOnce = yield* host.mostListedAtOnce(host.list(host.as("ann"), "prompts/list"));
          expect(atOnce).toBeLessThanOrEqual(4);
          const listed = yield* host.list(host.as("ann"), "prompts/list");
          expect(Object.keys(listed)).toHaveLength(apps.length);
        }),
      ),
    { runs: 1 },
  ),
  "a-list-only-members-get-is-asked-for": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("For members");
          const forMembers = { ...prompting, prompts: "members", toolsNeedMember: true } as const;
          yield* app.deploy(forMembers);
          expect(yield* host.toolNames(host.as("ann"), app.app)).toEqual(["look", "greet"]);
          for (const listedAgain of [false, true]) {
            if (listedAgain) {
              yield* app.age;
              yield* host.toolNames(host.as("ann"), app.app);
            }
            expect(yield* promptsOf(host, app)).toEqual(["greeting-for-ann"]);
            expect(yield* promptsOf(host, app, "bob")).toEqual(["greeting-for-bob"]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "an-app-out-of-reach-is-not-asked": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const everything = { ...prompting, resources: true };
          const open = yield* host.install("Open");
          const closed = yield* host.install("Closed");
          const removed = yield* host.install("Removed");
          for (const app of [open, closed, removed]) yield* app.deploy(everything);
          yield* removed.remove;
          for (const method of listMethods) {
            const { value, asked } = yield* host.askedDuring(
              host.list(host.as("ann", [closed.app]), method),
            );
            expect(Object.keys(value)).toEqual([open.app]);
            expect(asked).toEqual([{ app: open.app, method, member: "ann" }]);
          }
        }),
      ),
    { runs: 1 },
  ),
});
