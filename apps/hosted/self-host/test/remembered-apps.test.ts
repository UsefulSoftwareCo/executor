import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Exit, Schema } from "effect";
import { everything, rememberedApps, type Policy } from "../testing/remembered-apps.ts";
import declarations from "./remembered-apps.verifies.ts";

const ways = ["call", "execute"] as const;

const only = (app: string, entry: Record<string, unknown> = {}) =>
  ({
    kind: "tools",
    approval: "client",
    apps: [{ app, tools: { kind: "all" }, ...entry }],
  }) as unknown as Policy;
const eventsOnly = { tools: { kind: "selected", names: [] }, events: { kind: "all" } };
const readOnly = { tools: { kind: "readOnly" } };
const pinned = (account: string) => ({ targets: [{ kind: "account", id: account }] });

const retry = "Retryable (unchanged call): yes";
const executionOf = (answer: string) =>
  (
    JSON.parse(answer) as {
      readonly structuredContent: {
        readonly execution: {
          readonly ok: boolean;
          readonly value: ReadonlyArray<{ readonly ok: boolean; readonly error?: unknown }>;
          readonly error?: { readonly response?: { readonly retryable: boolean } };
          readonly toolCalls: ReadonlyArray<{ readonly name: string; readonly outcome: string }>;
        };
      };
    }
  ).structuredContent.execution;

const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const same = (client: string, by: (typeof ways)[number], ...paths: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const today = yield* host.askFresh(client, by, ...paths);
      const answered = yield* host.ask(client, by, ...paths);
      expect(answered.answer).toBe(today.answer);
      const order = (ran: ReadonlyArray<string>) => (by === "call" ? ran.toSorted() : ran);
      expect(order(answered.ran)).toEqual(order(today.ran));
      return { ...answered, today };
    });
  const remembering = (path: string, policy?: Policy) =>
    Effect.gen(function* () {
      const client = host.newClient(policy);
      yield* host.ask(client, "call", path);
      expect((yield* host.ask(client, "call", path)).hints).toEqual(["hit"]);
      return client;
    });
  const readsFailAfterWrite = (client: string, by: (typeof ways)[number]) =>
    Effect.gen(function* () {
      const written = yield* Deferred.make<void>();
      let failing = false;
      return yield* host.ask(client, by, "notes.write", "notes.fnd").pipe(
        (work) =>
          host.whileToolsDo(
            {
              write: Deferred.succeed(written, undefined).pipe(Effect.asVoid),
              fnd: Deferred.await(written).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    failing = true;
                  }),
                ),
              ),
            },
            work,
          ),
        (work) => host.whileAppsFail(work, () => failing),
      );
    });
  const otherReadsFail = (
    client: string,
    by: (typeof ways)[number],
    apps: { readonly notes: string; readonly journal: string },
    remembers: boolean,
  ) =>
    Effect.gen(function* () {
      const refused = yield* Deferred.make<void>();
      const work = host.ask(client, by, "notes.write", "journal.find");
      return yield* host.whileAppsFail(
        by === "call" ? host.whileToolsDo({ write: Deferred.await(refused) }, work) : work,
        (parameters) => {
          const own = parameters.includes(apps.journal);
          if (parameters.includes(apps.notes) || (!own && !remembers)) return false;
          if (own !== remembers) Deferred.doneUnsafe(refused, Exit.void);
          return true;
        },
      );
    });
  return { ...host, same, remembering, readsFailAfterWrite, otherReadsFail };
});

const Slug = Schema.Literals(["notes", "notes", "journal"]);
const Tool = Schema.Literals(["find", "find", "write", "fnd"]);
const Step = Schema.Union([
  Schema.Struct({
    does: Schema.Literals(["asks", "asks", "asks"]),
    by: Schema.Literals(ways),
    paths: Schema.Array(Schema.Struct({ slug: Slug, tool: Tool })).check(
      Schema.isBetweenLength(1, 2),
    ),
  }),
  Schema.Struct({
    does: Schema.Literals(["adds", "removes", "renames", "hides", "shares", "reformats", "links"]),
    slug: Slug,
    by: Schema.Literals(ways),
    tool: Tool,
  }),
  Schema.Struct({
    does: Schema.Literal("grants"),
    slug: Slug,
    by: Schema.Literals(ways),
    tool: Tool,
    policy: Schema.Literals(["all", "all", "one app", "one tool", "events", "read only", "pinned"]),
  }),
]);

tests(declarations, {
  "a-reused-slug-reaches-the-new-app": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        for (const by of ways) {
          const first = yield* host.addApp("notes");
          const client = yield* host.remembering("notes.find");
          yield* host.rename(first, "journal");
          const gone = yield* host.same(client, by, "notes.find");
          expect(gone.ran).toEqual([]);
          expect(gone.hints).toEqual(["stale"]);

          yield* host.rename(first, "notes");
          yield* host.ask(client, "call", "notes.find");
          yield* host.rename(first, "journal");
          const second = yield* host.addApp("notes");
          const reused = yield* host.same(client, by, "notes.find");
          expect(reused.ran).toEqual([`${second}.find`]);
          expect(reused.hints).toEqual(["stale", "none"]);
          const again = yield* host.same(client, by, "notes.find", "journal.find");
          expect(again.ran.toSorted()).toEqual([`${first}.find`, `${second}.find`].toSorted());
          expect(again.hints).toEqual(["hit", "hit"]);
          yield* host.remove(first);
          yield* host.remove(second);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "lost-access-runs-nothing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const other = yield* host.addApp("journal");
        for (const by of ways)
          for (const remembered of ["called", "listed"] as const)
            for (const loses of ["shared", "removed", "granted", "granted the tool"] as const) {
              const app = yield* host.addApp("notes");
              const client = yield* host.remembering(
                remembered === "called" ? "notes.find" : "journal.find",
              );
              if (loses === "shared") yield* host.share(app, "private");
              else if (loses === "removed") yield* host.remove(app);
              else
                host.regrant(
                  client,
                  loses === "granted"
                    ? only(other)
                    : only(app, { tools: { kind: "selected", names: ["write"] } }),
                );
              const { ran } = yield* host.same(client, by, "notes.find");
              expect(ran, `${remembered}, ${loses}`).toEqual([]);
              if (loses !== "removed") yield* host.remove(app);
            }
      }),
    { runs: 1, setup: hosted },
  ),
  "new-format-apps-are-never-remembered": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        const next = yield* host.addApp("next", { newFormat: true });
        const client = yield* host.remembering("notes.find");
        for (const by of ways)
          for (const path of ["next.find", "next.find", "next.fnd"]) {
            const asked = yield* host.same(client, by, path);
            expect(asked.ran).toEqual(path === "next.find" ? [`${next}.find`] : []);
            expect(asked.hints).toEqual(["none"]);
            expect(asked.catalogs).toBe(1);
            expect(asked.statements.length).toBeLessThanOrEqual(asked.today.statements.length);
          }
        expect((yield* host.ask(client, "call", "notes.find")).hints).toEqual(["hit"]);
      }),
    { runs: 1, setup: hosted },
  ),
  "a-hit-reads-only-its-batch": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        const client = yield* host.remembering("notes.find");
        for (const by of ways) {
          const { statements, hints, catalogs, today } = yield* host.same(client, by, "notes.find");
          expect(today.catalogs).toBe(1);
          expect(catalogs).toBe(0);
          expect(hints).toEqual(["hit"]);
          expect(today.statements).toEqual(expect.arrayContaining(statements));
          expect(statements.length).toBeLessThan(today.statements.length);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "grants-refuse-as-the-catalog-does": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const app = yield* host.addApp("notes", { account: true });
        const account = yield* host.link(app);
        const refused = [];
        for (const policy of [eventsOnly, readOnly, pinned(account), pinned("acc_other")]) {
          const client = yield* host.remembering("notes.find");
          host.regrant(client, only(app, policy));
          for (const by of ways)
            for (const path of ["notes.find", "notes.write", "notes.fnd"]) {
              const asked = yield* host.same(client, by, path);
              expect(asked.hints).not.toContain("hit");
              if (asked.ran.length === 0) refused.push([policy, by, path]);
            }
        }
        expect(refused).toHaveLength(6 + 4 + 2 + 6);
      }),
    { runs: 1, setup: hosted },
  ),
  "a-missing-tool-gets-the-same-suggestions": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        const client = yield* host.remembering("notes.find");
        const called = yield* host.same(client, "call", "notes.fnd");
        expect(called.hints).toEqual(["hit"]);
        expect(called.answer).toContain('"matches":["tools.notes.find"');
        const executed = yield* host.same(client, "execute", "notes.fnd");
        expect(executed.hints).toEqual(["hit"]);
        expect(executed.answer).toContain("Tool 'notes.fnd' is not available");
        expect(executed.answer).toContain("use search to find the app's tools");
      }),
    { runs: 1, setup: hosted },
  ),
  "a-failed-read-keeps-the-app": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        for (const by of ways) {
          const client = yield* host.remembering("notes.find");
          const failed = yield* host.whileAppsFail(host.ask(client, by, "notes.find"));
          expect(failed.ran).toEqual([]);
          expect(failed.hints).toEqual(["stale"]);
          expect(failed.answer).toContain('"ok":false');
          expect((yield* host.same(client, by, "notes.find")).hints).toEqual(["hit"]);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "an-outage-answers-as-the-catalog-does": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        for (const by of ways)
          for (const paths of [["notes.find"], ["notes.write", "notes.find"]]) {
            const client = yield* host.remembering("notes.find");
            const failed = yield* host.whileAppsFail(host.same(client, by, ...paths));
            expect(failed.ran).toEqual([]);
            expect(failed.hints).toContain("stale");
            expect(failed.answer).toContain(retry);
            expect(executionOf(failed.answer)).toMatchObject({ ok: false, toolCalls: [] });
          }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-finished-call-outlives-a-failed-listing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const app = yield* host.addApp("notes");
        const client = yield* host.remembering("notes.find");
        const today = yield* host.readsFailAfterWrite(host.newClient(), "call");
        const { answer, ran, hints } = yield* host.readsFailAfterWrite(client, "call");
        expect(hints).toEqual(["hit", "hit"]);
        expect(ran).toEqual([`${app}.write`]);
        expect(executionOf(answer)).toMatchObject({
          ok: true,
          value: [{ ok: true, value: { app, tool: "write" } }, { ok: false }],
        });
        expect(answer).toContain("StorageError");
        expect(executionOf(answer)).toEqual(executionOf(today.answer));
      }),
    { runs: 1, setup: hosted },
  ),
  "a-running-call-outlives-a-failed-listing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const notes = yield* host.addApp("notes");
        const apps = { notes, journal: yield* host.addApp("journal") };
        const client = yield* host.remembering("notes.find");
        const today = yield* host.otherReadsFail(host.newClient(), "call", apps, false);
        const { answer, ran, hints } = yield* host.otherReadsFail(client, "call", apps, true);
        expect(hints).toEqual(["hit", "stale"]);
        expect(ran).toEqual([`${notes}.write`]);
        expect(executionOf(answer)).toMatchObject({
          ok: true,
          value: [{ ok: true, value: { app: notes, tool: "write" } }, { ok: false }],
        });
        expect(answer).toContain("StorageError");
        expect(executionOf(answer).value[1]?.error).toEqual(
          executionOf(today.answer).value[1]?.error,
        );
      }),
    { runs: 1, setup: hosted },
  ),
  "a-program-that-wrote-is-not-told-to-retry": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const notes = yield* host.addApp("notes");
        const apps = { notes, journal: yield* host.addApp("journal") };
        const client = yield* host.remembering("notes.find");
        for (const asked of [
          yield* host.readsFailAfterWrite(client, "execute"),
          yield* host.otherReadsFail(client, "execute", apps, true),
        ]) {
          const { ok, error, toolCalls } = executionOf(asked.answer);
          expect(asked.ran).toEqual([`${notes}.write`]);
          expect(ok).toBe(false);
          expect(asked.answer).toContain("StorageError");
          expect(asked.answer).not.toContain(retry);
          expect(error?.response?.retryable).toBe(false);
          expect(toolCalls[0]).toMatchObject({ name: "notes.write", outcome: "success" });
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-left-group-runs-nothing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.shareWithGroup(yield* host.addApp("notes"));
        for (const by of ways) {
          const client = yield* host.remembering("notes.find");
          yield* host.leaveGroup;
          const left = yield* host.same(client, by, "notes.find");
          expect(left.ran).toEqual([]);
          expect(left.hints).toEqual(["stale"]);
          yield* host.joinGroup;
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-left-organization-runs-nothing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes");
        for (const by of ways) {
          const client = yield* host.remembering("notes.find");
          yield* host.leaveOrganization;
          const left = yield* host.same(client, by, "notes.find");
          expect(left.ran).toEqual([]);
          expect(left.hints).toEqual(["stale"]);
          expect(left.answer).toContain("OrganizationForbidden");
          yield* host.joinOrganization;
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-remembered-sign-in-is-checked-too": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const other = yield* host.addApp("journal");
        for (const by of ways)
          for (const loses of ["the slug", "the app", "the grant", "the sign-in"] as const) {
            const app = yield* host.addApp("notes");
            const client = yield* host.newCloudClient();
            yield* host.ask(client, by, "notes.find");
            const remembered = yield* host.same(client, by, "notes.find");
            expect(remembered.hints).toEqual(["hit"]);
            expect(remembered.signIns).toEqual(["verified"]);
            expect(remembered.ran).toEqual([`${app}.find`]);
            if (loses === "the sign-in") {
              host.revoke(client);
              const refused = yield* host.ask(client, by, "notes.write");
              expect(refused.status).toBe(401);
              expect(refused.signIns).toEqual(["refused"]);
              expect(refused.ran).toEqual([]);
            } else if (loses === "the slug") {
              yield* host.rename(app, "renamed");
              const next = yield* host.addApp("notes");
              const reused = yield* host.same(client, by, "notes.write");
              expect(reused.signIns).toEqual(["verified"]);
              expect(reused.ran).toEqual([`${next}.write`]);
              yield* host.remove(next);
            } else {
              if (loses === "the app") yield* host.share(app, "private");
              else host.regrant(client, only(other));
              const lost = yield* host.same(client, by, "notes.write");
              expect(lost.signIns).toEqual([loses === "the app" ? "verified" : "changed"]);
              expect(lost.ran).toEqual([]);
            }
            yield* host.remove(app);
          }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-slug-listed-again-stays-remembered": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const first = yield* host.addApp("notes");
        const client = yield* host.remembering("notes.find");
        yield* host.rename(first, "journal");
        const second = yield* host.addApp("notes");
        const twice = yield* host.same(client, "execute", "notes.find", "notes.find");
        expect(twice.hints).toEqual(["stale", "none", "stale", "none"]);
        const next = yield* host.same(client, "call", "notes.find");
        expect(next.ran).toEqual([`${second}.find`]);
        expect(next.hints).toEqual(["hit"]);
      }),
    { runs: 1, setup: hosted },
  ),
  "answers-as-the-catalog-does": property(
    { steps: Schema.Array(Step).check(Schema.isBetweenLength(6, 14)) },
    ({ steps }, { setup: host, reached, trace }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const apps = new Map<string, Effect.Success<ReturnType<typeof host.addApp>>>();
        const client = host.newClient();
        const add = (slug: string) =>
          Effect.map(host.addApp(slug, { account: slug === "journal" }), (app) =>
            apps.set(slug, app),
          );
        yield* add("notes");
        yield* host.ask(client, "call", "notes.find");
        const asks = (by: (typeof ways)[number], paths: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const asked = yield* host.same(client, by, ...paths);
            trace({ by, paths, hints: asked.hints, ran: asked.ran });
            for (const hint of asked.hints) reached(String(hint));
            if (asked.ran.length > 0 && asked.hints.includes("hit")) reached("ran remembered");
          });
        for (const step of steps) {
          trace(step);
          if ("paths" in step) {
            yield* asks(
              step.by,
              step.paths.map(({ slug, tool }) => `${slug}.${tool}`),
            );
            continue;
          }
          const { slug } = step;
          const app = apps.get(slug);
          if (step.does === "adds" && app === undefined) yield* add(slug);
          if (app === undefined) continue;
          if (step.does === "removes") {
            yield* host.remove(app);
            apps.delete(slug);
          } else if (step.does === "renames") {
            const to = slug === "notes" ? "journal" : "notes";
            const there = apps.get(to);
            yield* host.rename(app, "between");
            apps.delete(slug);
            if (there !== undefined) {
              yield* host.rename(there, slug);
              apps.set(slug, there);
            }
            yield* host.rename(app, to);
            apps.set(to, app);
          } else if (step.does === "hides") yield* host.share(app, "private");
          else if (step.does === "shares") yield* host.share(app, "everyone");
          else if (step.does === "reformats") yield* host.reformat(app);
          else if (step.does === "links") yield* host.link(app);
          else if ("policy" in step)
            host.regrant(
              client,
              {
                all: everything,
                "one app": only(app),
                "one tool": only(app, { tools: { kind: "selected", names: ["find"] } }),
                events: only(app, eventsOnly),
                "read only": only(app, readOnly),
                pinned: only(app, pinned("acc_other")),
              }[step.policy],
            );
          yield* asks(step.by, [`${slug}.${step.tool}`]);
        }
      }),
    { runs: 12, setup: hosted, mustReach: ["hit", "stale", "none", "ran remembered"] },
  ),
});
