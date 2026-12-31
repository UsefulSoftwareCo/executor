import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Result } from "effect";
import {
  askForGuide,
  onAPage,
  skill,
  skillFile,
  ways,
  withSkillsHost,
  type SkillRequest,
} from "../testing/deployment-skills.ts";
import declarations from "./deployment-skills.verifies.ts";

const readsSkills = (statement: string) => /\bskills\b/u.test(statement);

tests(declarations, {
  "a-deploy-between-the-reads-keeps-one-version": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const version = (edition: number) => ({
            id: `dpl_${edition}`,
            packaged: [skill("guide", `Edition ${edition}.`)],
            served: [],
          });
          yield* deploy(version(0));
          for (const [edition, way] of ways.entries()) {
            host.afterNextRead(deploy(version(edition + 1)));
            const answer = yield* askForGuide(host.request(), way, app);
            expect(answer).toEqual({ version: `dpl_${edition}`, guide: `Edition ${edition}.` });
          }
          expect(yield* askForGuide(host.request(), "listSkills", app)).toEqual({
            version: `dpl_${ways.length}`,
            guide: `Edition ${ways.length}.`,
          });
        }),
      ),
    { runs: 1 },
  ),
  "a-retry-serves-the-new-version": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          yield* deploy({
            id: "dpl_old",
            packaged: [skill("guide", "Old.")],
            served: [skill("live", "Old.")],
            servesSkills: false,
          });
          host.afterNextRead(
            deploy({
              id: "dpl_new",
              packaged: [skill("guide", "New."), skill("added", "New.")],
              served: [skill("live", "New.")],
            }),
          );
          const listed = yield* host.request().listSkills({ app });
          expect(listed.version).toBe("dpl_new");
          expect(listed.skills).toEqual(
            ["guide", "added", "live"].map((name) => ({ name, description: "New." })),
          );
          expect(listed).not.toHaveProperty("unavailable");
        }),
      ),
    { runs: 1 },
  ),
  "a-page-of-kept-skills-asks-no-app": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const asked: Array<string> = [];
          const served = {
            served: [skill("live", "Served live.")],
            onSkillRequest: (request: SkillRequest) => {
              asked.push(request.method);
              return request.answer();
            },
          };
          const names = (page: { readonly skills: ReadonlyArray<{ readonly name: string }> }) =>
            page.skills.map(({ name }) => name);
          yield* deploy({ id: "dpl_both", packaged: [skill("guide", "A guide.")], ...served });
          expect(names(yield* onAPage(host.request().bundleSkills({ app })))).toEqual(["guide"]);
          expect(names(yield* onAPage(host.request().listSkills({ app })))).toEqual(["guide"]);
          const unread = yield* Effect.flip(
            onAPage(host.request().readSkill(skillFile(app, "live"))),
          );
          expect(String(unread)).toContain("opening a page does not ask the app");
          yield* deploy({ id: "dpl_served", packaged: [], ...served });
          const none = yield* Effect.flip(onAPage(host.request().bundleSkills({ app })));
          expect(String(none)).toContain("opening a page does not ask the app");
          expect(asked).toEqual([]);
          expect(names(yield* host.request().bundleSkills({ app }))).toEqual(["live"]);
        }),
      ),
    { runs: 1 },
  ),
  "a-page-shows-packaged-skills-without-a-tool-list": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const listed: Array<string | undefined> = [];
          yield* deploy({
            id: "dpl_personal",
            packaged: [skill("guide", "A guide.")],
            served: [],
            listsTools: (caller) => {
              listed.push(caller);
              return caller === undefined
                ? {
                    error: {
                      code: -32001,
                      message: "Ask for someone",
                      data: { reason: "caller-required", prefix: null },
                    },
                  }
                : { tools: [] };
            },
          });
          const shown = yield* onAPage(host.request().bundleSkills({ app })).pipe(
            Effect.match({
              onFailure: String,
              onSuccess: ({ skills }) => skills.map(({ name }) => name),
            }),
          );
          expect(shown).toEqual(["guide"]);
          expect(listed.filter((caller) => caller !== undefined)).toEqual([]);
          yield* host.request().bundleSkills({ app });
          expect(listed.filter((caller) => caller !== undefined).length).toBeGreaterThan(0);
        }),
      ),
    { runs: 1 },
  ),
  "tools-never-read-skills": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { deploy } = yield* host.install("Manual");
          yield* deploy({
            id: "dpl_manual",
            packaged: [skill("guide", "A guide.")],
            served: [skill("live", "Served live.")],
          });
          const greet = { path: "tools.manual.greet", input: { name: "Ada" } };
          const work = [
            ...(["legacy", "optimized", "per-app", "all-tools"] as const).map((mode) => ({
              ask: host.mcp("tools/list", {}, mode),
              answers: "tools",
            })),
            {
              ask: host.mcp("tools/call", { name: "search", arguments: { query: "greets" } }),
              answers: "tools.manual.greet",
            },
            {
              ask: host.mcp("tools/call", { name: "call", arguments: { calls: greet } }),
              answers: "hello Ada",
            },
          ];
          for (const { ask, answers } of work) {
            const { value, statements } = yield* host.statements(ask);
            expect(value).toContain(answers);
            expect(statements).not.toEqual([]);
            expect(statements.filter(readsSkills)).toEqual([]);
          }
          const { value, statements } = yield* host.statements(host.mcp("skills/list"));
          expect(value).toContain("skill://manual/guide/SKILL.md");
          expect(value).toContain("skill://manual/live/SKILL.md");
          expect(statements.filter(readsSkills)).toHaveLength(1);
        }),
      ),
    { runs: 1 },
  ),
  "list-bundle-and-read-agree": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const guide = skill("guide", "Packaged guide.", {
            "references/long-name.md": "Long.",
            "b.md": "B.",
          });
          const both = skill("both", "Packaged and replaced.");
          const served = [skill("both", "Served instead."), skill("live", "Served live.")];
          yield* deploy({ id: "dpl_packaged", packaged: [guide], served: [] });
          for (const { revision } of [
            yield* host.request().listSkills({ app }),
            yield* host.request().bundleSkills({ app }),
            yield* host.request().readSkill(skillFile(app, "guide")),
          ])
            expect(revision).toBe(
              "c2fab4d3a63bdf658955d4524ec529cd52555558cb24be76bdf94076fd8682e7",
            );
          yield* deploy({ id: "dpl_manual", packaged: [guide, both], served });

          const listed = yield* host.request().listSkills({ app });
          const bundled = yield* host.request().bundleSkills({ app });
          const all = [guide, ...served];
          expect(listed.skills).toEqual(
            all.map(({ name, description }) => ({ name, description })),
          );
          expect(
            bundled.skills.map(({ name, description, files }) => ({
              name,
              description,
              files: Object.fromEntries(files.map(({ path, content }) => [path, content])),
            })),
          ).toEqual(all);
          expect(listed.revision).toBe(
            "fb26d9d26a6183513f4b114892e302b8854c0a7a367690377a8969e377723955",
          );
          expect(bundled.revision).toBe(listed.revision);
          for (const { name, files } of all)
            for (const [file, content] of Object.entries(files)) {
              const read = yield* host.request().readSkill(skillFile(app, name, file));
              expect(read).toMatchObject({
                name,
                version: "dpl_manual",
                revision: bundled.revision,
                file,
                content,
              });
              expect(read.files.toSorted()).toEqual(Object.keys(files).toSorted());
            }
        }),
      ),
    { runs: 1 },
  ),
  "one-order-whatever-the-app-registers-first": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          let turned = false;
          const listings: Array<ReadonlyArray<string>> = [];
          yield* deploy({
            id: "dpl_manual",
            packaged: [skill("zebra", "Packaged."), skill("both", "Packaged and replaced.")],
            served: [skill("both", "Served instead."), skill("live", "Served live.")],
            onSkillRequest: async ({ method, answer }) => {
              const response = await answer();
              if (method !== "skills/list") return response;
              const { result, ...rest } = (await response.json()) as {
                readonly result: { readonly skills: ReadonlyArray<{ readonly uri: string }> };
              };
              const byAddress = result.skills.toSorted((a, b) => (a.uri < b.uri ? -1 : 1));
              const skills = turned ? byAddress.toReversed() : byAddress;
              listings.push(skills.map(({ uri }) => uri));
              return Response.json({ ...rest, result: { ...result, skills } });
            },
          });
          const revisions: Array<string> = [];
          for (const now of [false, true]) {
            turned = now;
            const listed = yield* host.request().listSkills({ app });
            const bundled = yield* host.request().bundleSkills({ app });
            const read = yield* host.request().readSkill(skillFile(app, "live"));
            for (const { skills } of [listed, bundled]) {
              expect(skills.map(({ name }) => name)).toEqual(["zebra", "both", "live"]);
              expect(skills[1]?.description).toBe("Served instead.");
            }
            revisions.push(listed.revision, bundled.revision, read.revision);
          }
          expect(new Set(revisions).size).toBe(1);
          expect(listings.at(0)).toEqual(["skill://both/SKILL.md", "skill://live/SKILL.md"]);
          expect(listings.at(-1)).toEqual(["skill://live/SKILL.md", "skill://both/SKILL.md"]);
        }),
      ),
    { runs: 1 },
  ),
  "a-removed-app-fails": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          for (const way of ways)
            for (const [step, error] of [
              ["forget", "StorageError"],
              ["remove", "AppNotFound"],
            ] as const) {
              const installed = yield* host.install(`${way} ${step}`);
              yield* installed.deploy({
                id: `dpl_${way}_${step}`,
                packaged: [skill("guide", "A guide.")],
                served: [],
              });
              host.afterNextRead(installed[step]);
              const answer = yield* Effect.result(askForGuide(host.request(), way, installed.app));
              expect(Result.isFailure(answer) ? answer.failure : answer.success).toMatchObject({
                _tag: error,
              });
            }
        }),
      ),
    { runs: 1 },
  ),
});
