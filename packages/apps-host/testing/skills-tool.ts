import { Cause, Effect, ErrorReporter, Option, Schema } from "effect";
import { skill, withSkillsHost, type Skill, type SkillsHost } from "./deployment-skills.ts";

export const formats = ["old", "new"] as const;

const Answered = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      isError: Schema.optionalKey(Schema.Boolean),
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  }),
);
const Read = Schema.Struct({
  notice: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  skills: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, revision: Schema.String })),
  ),
});
const readOf = Schema.decodeUnknownOption(Schema.fromJsonString(Read));

export interface ToolAnswer {
  readonly failed: boolean;
  readonly text: string;
  readonly read: typeof Read.Type;
}

export type AskSkills = (input: unknown) => Effect.Effect<ToolAnswer, unknown>;

export const asking =
  (host: SkillsHost): AskSkills =>
  (input) =>
    host.mcp("tools/call", { name: "skills", arguments: input }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Answered)),
      Effect.map(({ result }) => {
        const text = result.content.map((part) => part.text).join("\n");
        return {
          failed: result.isError === true,
          text,
          read: Option.getOrElse(readOf(text), () => ({})),
        };
      }),
    );

export const nextCalls = (text: string): ReadonlyArray<unknown> =>
  [...text.slice(text.indexOf("Next call")).matchAll(/skills\((\{.*?\})\)/gu)].map(
    ([, input]) => JSON.parse(input ?? "") as unknown,
  );

export const withTwoApps = <A, E>(
  format: (typeof formats)[number],
  skills: { readonly manual: ReadonlyArray<Skill>; readonly other: ReadonlyArray<Skill> },
  use: (
    ask: AskSkills,
    redeploy: (packaged: ReadonlyArray<Skill>) => Effect.Effect<void, unknown>,
    wholeRevision: Effect.Effect<string, unknown>,
  ) => Effect.Effect<A, E>,
) =>
  withSkillsHost((host) =>
    Effect.gen(function* () {
      const install = (name: string) =>
        format === "old" ? host.installOldFormat(name) : host.install(name);
      const manual = yield* install("Manual");
      const other = yield* install("Other");
      yield* manual.deploy({ id: "dpl_first", packaged: skills.manual, served: [] });
      yield* other.deploy({ id: "dpl_other", packaged: skills.other, served: [] });
      return yield* use(
        asking(host),
        (packaged) => manual.deploy({ id: "dpl_second", packaged, served: [] }),
        Effect.map(
          Effect.suspend(() => host.request().listSkills({ app: manual.app })),
          ({ revision }) => revision,
        ),
      );
    }),
  );

export interface ServedApp {
  readonly requests: Array<string>;
  readonly reported: Array<string>;
  fails?: string;
  changes?: string;
}

export const withServedApp = <A, E>(use: (ask: AskSkills, app: ServedApp) => Effect.Effect<A, E>) =>
  withSkillsHost((host) =>
    Effect.gen(function* () {
      const app: ServedApp = { requests: [], reported: [] };
      const { deploy } = yield* host.install("Manual");
      yield* deploy({
        id: "dpl_first",
        packaged: [
          skill("guide", "Packaged.", {
            "packaged-page.md": "Packaged page.\n",
            "shared.md": "In the guide.\n",
          }),
          skill("tips", "Packaged too.", { "shared.md": "In the tips.\n" }),
        ],
        served: [0, 1].map((index) =>
          skill(`s${index}`, "Served.", {
            [`page-${index}.md`]: `This copy ${index}.\n`,
            "both.md": "In both.\n",
          }),
        ),
        onSkillRequest: async ({ method, uri, answer }) => {
          const asked = method === "skills/list" ? "list" : (uri ?? "");
          app.requests.push(asked);
          if (asked === app.fails) return new Response("restarting", { status: 503 });
          const answered = await answer();
          return asked === app.changes
            ? new Response((await answered.text()).replace("This copy", "Another copy"), {
                headers: { "content-type": "application/json" },
              })
            : answered;
        },
      });
      return yield* use(asking(host), app).pipe(
        Effect.provide(
          ErrorReporter.layer([
            ErrorReporter.make(({ cause }) => {
              app.reported.push(JSON.stringify(Cause.squash(cause)));
            }),
          ]),
        ),
      );
    }),
  );
