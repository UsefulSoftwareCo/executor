import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Result } from "effect";
import { skill, skillFile, withSkillsHost, type Skill } from "../testing/deployment-skills.ts";
import { slowRemote } from "../testing/slow-remote.ts";
import declarations from "./skill-reads.verifies.ts";

const readsAtOnce = 8;
const names = Array.from({ length: 24 }, (_, index) => `skill-${index + 1}`);
const remote = names.map((name) =>
  skill(name, `How to use ${name}.`, { "references/more.md": `More about ${name}.` }),
);
const uriOf = (name: string, file = "SKILL.md") => `skill://${name}/${file}`;

const filesOf = (skills: ReadonlyArray<Skill>) =>
  Object.fromEntries(skills.map(({ name, files }) => [name, files]));
const requestsOf = (operations: number, reads: number) => ({
  "server/discover": operations,
  "skills/list": operations,
  "resources/read": reads,
});
const bundledFiles = (bundle: {
  readonly skills: ReadonlyArray<{
    readonly name: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  }>;
}) =>
  Object.fromEntries(
    bundle.skills.map(({ name, files }) => [
      name,
      Object.fromEntries(files.map(({ path, content }) => [path, content])),
    ]),
  );

tests(declarations, {
  "one-skill-reads-one-file": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const { reads, asked, onRequest, onSkillRequest, onItsTime } = yield* slowRemote();
          yield* deploy({ id: "dpl_1", packaged: [], served: remote, onRequest, onSkillRequest });
          const wanted = remote.at(-1)!;
          for (const file of ["SKILL.md", "references/more.md"]) {
            const read = yield* onItsTime(
              Effect.result(host.request().readSkill(skillFile(app, wanted.name, file))),
            );
            expect(Result.isSuccess(read) ? read.success : String(read.failure)).toMatchObject({
              name: wanted.name,
              file,
              content: wanted.files[file],
              files: expect.arrayContaining(["SKILL.md", "references/more.md"]),
            });
            expect(reads).toEqual([uriOf(wanted.name, file)]);
            expect(asked().requests).toEqual(requestsOf(1, 1));
          }
        }),
      ),
    { runs: 1 },
  ),
  "every-skill-is-read-several-at-once": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const { asked, onRequest, onSkillRequest, onItsTime } = yield* slowRemote();
          yield* deploy({ id: "dpl_1", packaged: [], served: remote, onRequest, onSkillRequest });
          const bundled = yield* onItsTime(host.request().bundleSkills({ app }));
          const filesRead = remote.length * 2;
          expect(asked()).toEqual({
            requests: requestsOf(1, filesRead),
            mostReadsAtOnce: readsAtOnce,
            readsAskedTogether: Array.from({ length: filesRead / readsAtOnce }, () => readsAtOnce),
          });
          expect(bundledFiles(bundled)).toEqual(filesOf(remote));
        }),
      ),
    { runs: 1 },
  ),
  "a-slow-or-broken-skill-costs-only-itself": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const [stuck, broken, ...healthy] = remote;
          const { asked, onRequest, onSkillRequest, onItsTime } = yield* slowRemote((request) =>
            request.uri === uriOf(stuck!.name)
              ? "never"
              : request.uri === uriOf(broken!.name)
                ? Promise.resolve(new Response("this skill is broken", { status: 500 }))
                : request.answer(),
          );
          yield* deploy({
            id: "dpl_1",
            packaged: [skill(broken!.name, "An older packaged copy.")],
            served: remote,
            onRequest,
            onSkillRequest,
          });
          const read = (name: string) =>
            Effect.result(host.request().readSkill(skillFile(app, name)));
          const [bundled, well, hung, failed] = yield* onItsTime(
            Effect.all(
              [
                host.request().bundleSkills({ app }),
                read(healthy[0]!.name),
                read(stuck!.name),
                read(broken!.name),
              ],
              { concurrency: "unbounded" },
            ),
          );
          expect(bundledFiles(bundled)).toEqual(filesOf(healthy));
          const readAlone = [well, hung, failed].length;
          const unreadable = [stuck, broken].length;
          expect(asked().requests).toEqual(
            requestsOf(1 + readAlone, healthy.length * 2 + unreadable + readAlone),
          );
          expect(asked().mostReadsAtOnce).toBe(11);
          expect(Result.isSuccess(well) && well.success.content).toBe(
            healthy[0]!.files["SKILL.md"],
          );
          for (const [name, answer, why] of [
            [stuck!.name, hung, "timed out"],
            [broken!.name, failed, "500"],
          ] as const) {
            expect(Result.isFailure(answer) ? answer.failure : answer.success).toMatchObject({
              _tag: "AppEvaluationFailed",
              reason: expect.stringContaining(`The skill ${name} `),
              failure: { errorName: "SkillCatalogFailed" },
            });
            expect(Result.isFailure(answer) && String(answer.failure)).toContain(why);
          }
        }),
      ),
    { runs: 1 },
  ),
  "what-is-not-listed-is-not-asked-for": property(
    {},
    () =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { app, deploy } = yield* host.install("Manual");
          const [others, shared] = remote;
          const reads: Array<string> = [];
          let listable = true;
          yield* deploy({
            id: "dpl_1",
            packaged: [],
            served: [others!, shared!],
            onSkillRequest: async ({ method, uri, caller, answer }) => {
              if (method === "resources/read") {
                reads.push(uri ?? "");
                return answer();
              }
              if (!listable) return new Response("the app is restarting", { status: 503 });
              const listed = (await (await answer()).json()) as {
                readonly result: { readonly skills: ReadonlyArray<{ readonly uri: string }> };
              };
              return Response.json({
                ...listed,
                result: {
                  ...listed.result,
                  skills: listed.result.skills.filter(
                    (each) => caller !== "member" || each.uri !== uriOf(others!.name),
                  ),
                },
              });
            },
          });
          const read = (name: string, file?: string) =>
            Effect.map(
              Effect.result(host.request().readSkill(skillFile(app, name, file))),
              (answer) => (Result.isFailure(answer) ? answer.failure : answer.success),
            );
          expect(yield* read(others!.name)).toMatchObject({ _tag: "AppSkillNotFound" });
          expect(yield* read(shared!.name, "references/other.md")).toMatchObject({
            _tag: "AppSkillNotFound",
          });
          listable = false;
          expect(yield* read(shared!.name)).toMatchObject({
            _tag: "AppEvaluationFailed",
            failure: { errorName: "SkillCatalogFailed" },
          });
          expect(reads).toEqual([]);
          listable = true;
          expect(yield* read(shared!.name)).toMatchObject({ content: shared!.files["SKILL.md"] });
          expect(reads).toEqual([uriOf(shared!.name)]);
        }),
      ),
    { runs: 1 },
  ),
});
