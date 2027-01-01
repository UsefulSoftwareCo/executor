import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { skill, withSkillsHost } from "../testing/deployment-skills.ts";
import { asking, formats, nextCalls, withServedApp, withTwoApps } from "../testing/skills-tool.ts";
import declarations from "./skills-tool.verifies.ts";

const authoring = skill("app-authoring", "Build apps.", {
  "deploy.md": "How to deploy.\n",
  "setup.md": "Set up authoring.\n",
  "upgrades/two.md": "Upgrade to two.\n",
  "code-mode.md": "The authoring page about code.\n",
});
const manual = [authoring, skill("code-mode", "Call tools.", { "setup.md": "Set up code.\n" })];
const other = [skill("tour", "Look around.", { "secret-page.md": "Another app's page.\n" })];
const apps = { manual, other };
const eachFormat = <E>(test: (format: (typeof formats)[number]) => Effect.Effect<void, E>) =>
  Effect.forEach(formats, test, { discard: true });
const list = { app: "manual" };
const guide = { app: "manual", name: "app-authoring" };

tests(declarations, {
  "a-page-given-as-the-name-opens": property(
    {},
    () =>
      eachFormat((format) =>
        withTwoApps(format, apps, (ask) =>
          Effect.gen(function* () {
            for (const [name, file, content] of [
              ["deploy.md", "deploy.md", "How to deploy.\n"],
              ["app-authoring/deploy.md", "deploy.md", "How to deploy.\n"],
              ["deploy", "deploy.md", "How to deploy.\n"],
              ["upgrades/two.md", "upgrades/two.md", "Upgrade to two.\n"],
              ["app-authoring/setup.md", "setup.md", "Set up authoring.\n"],
            ]) {
              const opened = yield* ask({ ...list, name });
              expect(opened.failed, opened.text).toBe(false);
              expect(opened.read).toMatchObject({ name: "app-authoring", file, content });
              expect(opened.read).toEqual((yield* ask({ ...guide, file })).read);
            }
            expect((yield* ask({ ...list, name: "code-mode" })).read).toMatchObject({
              name: "code-mode",
              file: "SKILL.md",
            });

            const twice = yield* ask({ ...list, name: "setup.md" });
            expect(twice.failed, twice.text).toBe(true);
            expect(nextCalls(twice.text)).toEqual([
              { ...guide, file: "setup.md" },
              { ...list, name: "code-mode", file: "setup.md" },
            ]);

            const nowhere = yield* ask({ ...list, name: "secret-page.md" });
            expect(nowhere.failed, nowhere.text).toBe(true);
            expect(nextCalls(nowhere.text)).toEqual([list]);
          }),
        ),
      ),
    { runs: 1 },
  ),
  "a-page-given-as-name-and-file-opens": property(
    {},
    () =>
      eachFormat((format) =>
        withTwoApps(format, apps, (ask) =>
          Effect.gen(function* () {
            const page = { ...guide, file: "deploy.md" };
            const { read } = yield* ask(page);
            for (const [name, file] of [
              ["deploy.md", "deploy.md"],
              ["deploy", "deploy.md"],
              ["app-authoring/deploy.md", "deploy.md"],
              ["deploy.md", "app-authoring/deploy.md"],
            ]) {
              const opened = yield* ask({ ...list, name, file });
              expect(opened.failed, opened.text).toBe(false);
              expect(opened.read).toEqual(read);
            }

            const twice = yield* ask({ ...list, name: "setup.md", file: "setup.md" });
            expect(twice.failed, twice.text).toBe(true);
            expect(nextCalls(twice.text)).toEqual([
              { ...guide, file: "setup.md" },
              { ...list, name: "code-mode", file: "setup.md" },
            ]);
            expect(
              (yield* ask({ ...list, name: "app-authoring/setup.md", file: "setup.md" })).read,
            ).toMatchObject({ name: "app-authoring", file: "setup.md" });

            expect((yield* ask({ ...list, name: "deploy.md", file: "SKILL.md" })).read).toEqual(
              read,
            );

            const skillWins = yield* ask({ ...list, name: "code-mode", file: "code-mode.md" });
            expect(skillWins.failed, skillWins.text).toBe(true);
            expect(skillWins.text).toContain('no file "code-mode.md" in the skill');

            const differ = yield* ask({ ...list, name: "upgrades/two.md", file: "deploy.md" });
            expect(differ.failed, differ.text).toBe(true);
            expect(nextCalls(differ.text)).toEqual([page]);
          }),
        ),
      ),
    { runs: 1 },
  ),
  "a-short-revision-is-the-whole-one": property(
    {},
    () =>
      eachFormat((format) =>
        withTwoApps(format, apps, (ask, redeploy, wholeRevision) =>
          Effect.gen(function* () {
            const read = yield* ask(guide);
            const short = read.read.revision ?? "";
            expect(short).toMatch(/^[a-f0-9]{12}$/u);
            for (const listing of [{}, list])
              expect((yield* ask(listing)).read.skills).toContainEqual({
                name: "app-authoring",
                revision: short,
              });
            const whole = yield* wholeRevision;
            expect(whole).toMatch(new RegExp(`^${short}[a-f0-9]{52}$`, "u"));
            const page = { ...guide, file: "deploy.md" };
            const pinned = [short, whole];
            for (const revision of pinned)
              for (const input of [list, guide, page, { ...list, name: "deploy.md" }]) {
                const answer = yield* ask({ ...input, revision });
                expect(answer.failed, answer.text).toBe(false);
                expect(answer.text).toBe((yield* ask(input)).text);
              }

            yield* redeploy([skill("app-authoring", "Build.", { "deploy.md": "Changed.\n" })]);
            for (const revision of pinned)
              for (const input of [list, guide, page, { ...list, name: "deploy.md" }]) {
                const refused = yield* ask({ ...input, revision });
                expect(refused.failed, refused.text).toBe(true);
                expect(refused.text).toMatch(
                  /^SkillRevisionChanged .* changed since the revision/u,
                );
                expect(refused.text).toContain("Retryable (unchanged call): no.");
                expect(nextCalls(refused.text)).toEqual([input]);
              }
            expect((yield* ask(page)).read.content).toBe("Changed.\n");
          }),
        ),
      ),
    { runs: 1 },
  ),
  "an-invalid-revision-opens-the-page-and-says-so": property(
    {},
    () =>
      eachFormat((format) =>
        withTwoApps(format, apps, (ask, _redeploy, wholeRevision) =>
          Effect.gen(function* () {
            const whole = yield* wholeRevision;
            const invalid = [
              whole.slice(0, 61),
              whole.slice(0, 13),
              whole.slice(0, 11),
              "latest",
              "",
              null,
            ];
            for (const input of [
              list,
              guide,
              { ...guide, file: "deploy.md" },
              { ...list, name: "deploy.md" },
            ]) {
              const current = yield* ask(input);
              for (const revision of invalid) {
                const opened = yield* ask({ ...input, revision });
                expect(opened.failed, opened.text).toBe(false);
                expect(opened.text).toMatch(
                  /^\{\s*"notice":\s*"The revision you gave is not complete or not valid, so /u,
                );
                const { notice, ...rest } = opened.read;
                expect(notice).toContain(`at revision ${whole.slice(0, 12)}.`);
                expect(notice).not.toContain("changed");
                expect(rest).toEqual(current.read);
              }
            }
          }),
        ),
      ),
    { runs: 1 },
  ),
  "a-revision-nobody-can-check-is-not-called-changed": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { deploy } = yield* host.install("Manual");
          const ask = asking(host);
          const version = { packaged: manual, served: [skill("live", "Served.")] };
          yield* deploy({ ...version, id: "dpl_first" });
          const { revision } = (yield* ask(guide)).read;
          yield* deploy({ ...version, id: "dpl_second", servesSkills: false });
          for (const input of [list, guide, { ...list, name: "deploy.md" }]) {
            const refused = yield* ask({ ...input, revision });
            expect(refused.failed, refused.text).toBe(true);
            expect(refused.text).toContain("cannot tell whether");
            expect(refused.text).not.toContain("SkillRevisionChanged");
            expect(nextCalls(refused.text)).toEqual([input]);
            expect((yield* ask(input)).failed).toBe(false);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-page-costs-one-list-and-one-file": property(
    {},
    () =>
      withServedApp((ask, app) =>
        Effect.gen(function* () {
          const { revision } = (yield* ask({ ...list, name: "s1" })).read;
          for (const input of [
            { ...list, name: "s1" },
            { ...list, name: "s1", file: "page-1.md" },
            { ...list, name: "page-1.md" },
            { ...list, name: "s1/page-1.md" },
            { ...list, name: "page-1" },
            { ...list, name: "page-1", revision },
            { ...list, name: "page-1", revision: "latest" },
          ]) {
            app.requests.length = 0;
            const opened = yield* ask(input);
            expect(opened.failed, opened.text).toBe(false);
            expect(opened.read.name).toBe("s1");
            expect(app.requests, JSON.stringify(input)).toEqual([
              "list",
              `skill://s1/${opened.read.file ?? ""}`,
            ]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-listed-page-that-cannot-be-read-is-not-missing": property(
    {},
    () =>
      withServedApp((ask, app) =>
        Effect.gen(function* () {
          app.fails = "skill://s1/page-1.md";
          const unread = yield* ask({ ...list, name: "page-1" });
          expect(unread.failed, unread.text).toBe(true);
          expect(unread.text).toContain('The skill "s1" of the app manual lists "page-1.md"');
          expect(unread.text).toContain("could not read it");
          expect(unread.text).toContain("Retryable (unchanged call): yes.");
          expect(unread.text).not.toContain("found no");
          expect(nextCalls(unread.text)).toEqual([{ ...list, name: "s1", file: "page-1.md" }]);
          expect((yield* ask({ ...list, name: "page-0" })).read.file).toBe("page-0.md");

          app.fails = "skill://s1/both.md";
          const twice = yield* ask({ ...list, name: "both" });
          expect(twice.failed, twice.text).toBe(true);
          expect(nextCalls(twice.text)).toEqual(
            ["s0", "s1"].map((name) => ({ ...list, name, file: "both.md" })),
          );
        }),
      ),
    { runs: 1 },
  ),
  "a-miss-in-an-incomplete-list-says-so": property(
    {},
    () =>
      withServedApp((ask, app) =>
        Effect.gen(function* () {
          const whole = yield* ask({ ...list, name: "nothing.md" });
          expect(whole.text).not.toContain("incomplete");
          expect(nextCalls(whole.text)).toEqual([list]);
          app.fails = "list";
          const opened = yield* ask({ ...list, name: "packaged-page" });
          expect(opened.failed, opened.text).toBe(false);
          expect(opened.read).toMatchObject({ name: "guide", file: "packaged-page.md" });
          expect(opened.read.notice).toContain("could not list all skills of the app manual");
          expect((yield* ask({ ...list, name: "guide" })).read).not.toHaveProperty("notice");
          for (const input of [
            { ...list, name: "shared.md" },
            { ...list, name: "shared.md", file: "shared.md" },
          ]) {
            const several = yield* ask(input);
            expect(several.failed, several.text).toBe(true);
            expect(several.text).toContain("is incomplete, so there may be more");
            expect(nextCalls(several.text)).toEqual([
              { ...list, name: "guide", file: "shared.md" },
              { ...list, name: "tips", file: "shared.md" },
            ]);
          }
          app.reported.length = 0;
          for (const input of [
            { ...list, name: "page-1.md" },
            { ...list, name: "s1" },
            { ...list, name: "s1", file: "page-1.md" },
          ]) {
            const missed = yield* ask(input);
            expect(app.reported.at(-1), missed.text).toContain("could not be read");
            app.reported.length = 0;
            expect(missed.failed, missed.text).toBe(true);
            expect(missed.text).toContain("the list of its skills is incomplete");
            expect(missed.text).toContain("may still exist");
            expect(missed.text).toContain("Retryable (unchanged call): yes.");
            expect(nextCalls(missed.text)).toEqual([input]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "a-revision-holds-for-the-list-and-its-page": property(
    {},
    () =>
      withServedApp((ask, app) =>
        Effect.gen(function* () {
          const { revision } = (yield* ask({ ...list, name: "s1" })).read;
          app.requests.length = 0;
          const other = yield* ask({ ...list, name: "page-1", revision: "0123456789ab" });
          expect(other.text).toContain("SkillRevisionChanged");
          expect(app.requests).toEqual(["list"]);
          app.changes = "skill://s1/page-1.md";
          const changed = yield* ask({ ...list, name: "page-1", revision });
          expect(changed.failed, changed.text).toBe(true);
          expect(changed.text).toContain("could not read it");
          expect(changed.text).not.toContain("Another copy");
        }),
      ),
    { runs: 1 },
  ),
  "a-skill-left-out-hides-no-change": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { deploy } = yield* host.install("Manual");
          const ask = asking(host);
          const faulty = skill("faulty", "");
          yield* deploy({ id: "dpl_first", packaged: [...manual, faulty], served: [] });
          const { revision } = (yield* ask(guide)).read;
          for (const input of [list, guide, { ...list, name: "deploy.md" }])
            expect((yield* ask({ ...input, revision })).failed).toBe(false);
          yield* deploy({
            id: "dpl_second",
            packaged: [skill("app-authoring", "Build.", { "deploy.md": "Changed.\n" }), faulty],
            served: [],
          });
          for (const input of [list, guide, { ...list, name: "deploy.md" }]) {
            const refused = yield* ask({ ...input, revision });
            expect(refused.failed, refused.text).toBe(true);
            expect(refused.text).toMatch(/^SkillRevisionChanged /u);
            expect(nextCalls(refused.text)).toEqual([input]);
          }
        }),
      ),
    { runs: 1 },
  ),
  "every-refusal-names-the-next-call": property(
    {},
    () =>
      eachFormat((format) =>
        withTwoApps(format, apps, (ask) =>
          Effect.gen(function* () {
            for (const [input, next] of [
              [{ name: "deploy.md" }, [{}]],
              [{ app: "Not A Slug", name: "deploy.md" }, [{}]],
              [{ app: "missing", name: "deploy.md" }, [{}]],
              [{ ...list, name: "" }, [list]],
              [{ ...list, name: 7 }, [list]],
              [{ ...list, name: "nothing-like-it" }, [list]],
              [
                { ...list, name: "Code Mode" },
                [
                  { ...list, name: "code-mode" },
                  { ...guide, file: "code-mode.md" },
                ],
              ],
              [
                { ...list, name: "skills/app-authoring/deploy.md" },
                [{ ...guide, file: "deploy.md" }],
              ],
              [{ ...list, file: "deploy.md" }, [{ ...guide, file: "deploy.md" }]],
              [{ ...list, file: "nothing-like-it.md" }, [list]],
              [{ ...list, file: "SKILL.md" }, [guide, { ...list, name: "code-mode" }]],
              [{ ...list, file: "deploy.md", version: "2" }, [list]],
              [{ ...list, file: "deploy.md", accounts: {} }, [list]],
              [
                { ...list, name: "authoring", file: "deploy.md" },
                [{ ...guide, file: "deploy.md" }],
              ],
              [{ ...guide, file: "app-authoring/deploy.md" }, [{ ...guide, file: "deploy.md" }]],
              [{ ...guide, file: "nothing-like-it.md" }, [guide]],
              [{ ...guide, file: "/deploy.md" }, [guide]],
              [{ ...guide, version: "2" }, [guide]],
              [{ ...guide, accounts: { desk: "acc_1" } }, [guide]],
              ...(format === "old" ? [[{ ...guide, version: "dpl_gone" }, [guide]] as const] : []),
            ] as const) {
              const refused = yield* ask(input);
              const about = `${JSON.stringify(input)} → ${refused.text}`;
              expect(refused.failed, about).toBe(true);
              expect(refused.text, about).toMatch(/[a-z] [a-z].*\. .*Next call/u);
              expect(refused.text, about).not.toMatch(/Expected|<filter>|Invalid parameters/u);
              expect(nextCalls(refused.text), about).toEqual(next);
              for (const call of nextCalls(refused.text)) {
                const answer = yield* ask(call);
                expect(answer.failed, `${about} → ${answer.text}`).toBe(false);
              }
            }
          }),
        ),
      ),
    { runs: 1 },
  ),
});
