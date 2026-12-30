import { localHost, pick, property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./apps-model.verifies.ts";

const seed = 20261126;

const names = [
  "Notes",
  "notes",
  "Notes!",
  "Search",
  "!!!",
  "Weather report",
  "weather-report",
  "Ünïcode Café",
] as const;

const NameRef = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: names.length }));
const AppRef = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }));

const Command = Schema.Union([
  Schema.Struct({ op: Schema.Literal("create"), name: NameRef }),
  Schema.Struct({ op: Schema.Literal("get"), app: AppRef }),
  Schema.Struct({ op: Schema.Literal("rename"), app: AppRef, name: NameRef }),
  Schema.Struct({ op: Schema.Literal("remove"), app: AppRef }),
  Schema.Struct({ op: Schema.Literal("create without index.ts"), name: NameRef }),
]);
type Command = typeof Command.Type;

const nameRef = Arbitrary.schema(NameRef);
const appRef = Arbitrary.schema(AppRef);

const command = pick([
  "create",
  "create",
  "create",
  "rename",
  "rename",
  "get",
  "remove",
  "create without index.ts",
] as const).pipe(
  Arbitrary.flatMap((op): Arbitrary.Arbitrary<Command> => {
    if (op === "create" || op === "create without index.ts")
      return nameRef.pipe(Arbitrary.map((name) => ({ op, name })));
    if (op === "rename")
      return Arbitrary.all({ app: appRef, name: nameRef }).pipe(
        Arbitrary.map(({ app, name }) => ({ op, app, name })),
      );
    return appRef.pipe(Arbitrary.map((app) => ({ op, app })));
  }),
);

const commands = Arbitrary.array(command, { minLength: 1, maxLength: 12 });

const ListedApp = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
const Tagged = Schema.Struct({ _tag: Schema.String });

const index = `import { defineApp, object, query, router, string } from "apps";

const greet = query(
  { description: "Greet someone by name", input: object({ name: string() }) },
  async (_ctx, { name }) => ({ greeting: \`Hello, \${name}!\` }),
);

export default defineApp({}, { tools: router({ greet }) });
`;

interface Modelled {
  readonly owner: string;
  readonly name: string;
  readonly slug: string;
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase().trim();

interface Step {
  readonly step: number;
  readonly command: Command;
  readonly name?: string;
  readonly status: number;
  readonly tag: string;
}

const run = (sequence: ReadonlyArray<Command>, record: (step: Step) => void) =>
  Effect.gen(function* () {
    const host = yield* localHost;
    const client = yield* host.http();
    const call = (request: HttpClientRequest.HttpClientRequest) =>
      client.execute(request).pipe(
        Effect.flatMap((response) =>
          response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
        ),
        Effect.scoped,
        Effect.orDie,
      );
    const json = (text: string): unknown => (text === "" ? undefined : JSON.parse(text));
    const tagOf = (text: string) =>
      Schema.decodeUnknownOption(Tagged)(json(text)).pipe((tag) =>
        tag._tag === "Some" ? tag.value._tag : "",
      );
    const list = call(HttpClientRequest.get("/v1/apps")).pipe(
      Effect.map(({ text }) => Schema.decodeUnknownSync(Schema.Array(ListedApp))(json(text))),
    );
    const initial = yield* list;
    const builtIn = initial[0];
    if (builtIn === undefined || initial.length !== 1)
      return yield* new Violation({ message: "a fresh install lists exactly one built-in app" });
    const model = new Map<string, Modelled>([
      [builtIn.id, { owner: builtIn.owner, name: builtIn.name, slug: builtIn.slug }],
    ]);
    const created: Array<string> = [];
    const nameOf = (ref: number) => names[ref] ?? builtIn.name;
    const appOf = (ref: number) => {
      if (ref === 0) return builtIn.id;
      return created[ref - 1] ?? "app_unknown";
    };
    const fail = (step: number, message: string) =>
      new Violation({ message: `step ${step + 1}: ${message}` });
    const nameTaken = (name: string, except?: string) =>
      [...model].some(
        ([id, app]) => id !== except && app.owner === "local" && fold(app.name) === fold(name),
      );
    const slugHolder = (slug: string, except?: string) =>
      [...model].find(([id, app]) => id !== except && app.owner === "local" && app.slug === slug);
    for (const [step, command] of sequence.entries()) {
      const before = new Map(model);
      if (command.op === "create" || command.op === "create without index.ts") {
        const name = nameOf(command.name);
        const files =
          command.op === "create"
            ? [{ path: "index.ts", content: index }]
            : [{ path: "README.md", content: "# Not an app\n" }];
        const answer = yield* call(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps"), {
            owner: "local",
            name,
            files,
          }),
        );
        record({ step: step + 1, command, name, status: answer.status, tag: tagOf(answer.text) });
        if (command.op === "create without index.ts") {
          if (answer.status !== 400 || tagOf(answer.text) !== "RequestInvalid")
            return yield* fail(
              step,
              `creating "${name}" without index.ts answered ${answer.status} ${tagOf(answer.text)}, not 400 RequestInvalid`,
            );
        } else if (answer.status === 200) {
          const app = Schema.decodeUnknownSync(ListedApp)(json(answer.text));
          if (app.name !== name)
            return yield* fail(step, `created "${name}" but the app is named "${app.name}"`);
          if (nameTaken(name))
            return yield* fail(step, `created "${name}" although an app named like it exists`);
          const holder = slugHolder(app.slug);
          if (holder !== undefined)
            return yield* fail(
              step,
              `created "${name}" with slug ${app.slug}, which ${holder[1].name} already has`,
            );
          model.set(app.id, { owner: app.owner, name: app.name, slug: app.slug });
          created.push(app.id);
        } else if (answer.status === 409) {
          const tag = tagOf(answer.text);
          if (tag === "AppNameTaken" && !nameTaken(name))
            return yield* fail(
              step,
              `creating "${name}" was refused as AppNameTaken, but no app is named like it`,
            );
          if (tag !== "AppNameTaken" && tag !== "AppSlugTaken")
            return yield* fail(step, `creating "${name}" answered 409 ${tag}`);
        } else {
          return yield* fail(
            step,
            `creating "${name}" answered ${answer.status} ${tagOf(answer.text)}`,
          );
        }
      }
      if (command.op === "get") {
        const id = appOf(command.app);
        const answer = yield* call(HttpClientRequest.get(`/v1/apps/${id}`));
        record({ step: step + 1, command, status: answer.status, tag: tagOf(answer.text) });
        const expected = model.get(id);
        if (expected === undefined && answer.status !== 404)
          return yield* fail(step, `reading an app that does not exist answered ${answer.status}`);
        if (expected !== undefined) {
          if (answer.status !== 200)
            return yield* fail(
              step,
              `reading ${expected.name} answered ${answer.status} ${tagOf(answer.text)}`,
            );
          const app = Schema.decodeUnknownSync(ListedApp)(json(answer.text));
          if (app.name !== expected.name || app.slug !== expected.slug)
            return yield* fail(step, `reading ${expected.name} returned ${app.name} (${app.slug})`);
        }
      }
      if (command.op === "rename") {
        const id = appOf(command.app);
        const name = nameOf(command.name);
        const answer = yield* call(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.patch(`/v1/apps/${id}/name`), {
            name,
          }),
        );
        record({ step: step + 1, command, name, status: answer.status, tag: tagOf(answer.text) });
        const current = model.get(id);
        if (id === builtIn.id) {
          if (answer.status < 400)
            return yield* fail(step, `renaming the built-in app answered ${answer.status}`);
        } else if (current === undefined) {
          if (answer.status !== 404)
            return yield* fail(
              step,
              `renaming an app that does not exist answered ${answer.status}`,
            );
        } else if (answer.status === 200) {
          const app = Schema.decodeUnknownSync(ListedApp)(json(answer.text));
          if (app.name !== name)
            return yield* fail(step, `renamed to "${name}" but the app is named "${app.name}"`);
          if (nameTaken(name, id))
            return yield* fail(step, `renamed to "${name}" although another app is named like it`);
          const holder = slugHolder(app.slug, id);
          if (holder !== undefined)
            return yield* fail(
              step,
              `renamed to "${name}" with slug ${app.slug}, which ${holder[1].name} already has`,
            );
          model.set(id, { owner: app.owner, name: app.name, slug: app.slug });
        } else if (answer.status === 409) {
          const tag = tagOf(answer.text);
          if (tag === "AppNameTaken" && !nameTaken(name, id))
            return yield* fail(
              step,
              `renaming to "${name}" was refused as AppNameTaken, but no other app is named like it`,
            );
          if (tag !== "AppNameTaken" && tag !== "AppSlugTaken")
            return yield* fail(step, `renaming to "${name}" answered 409 ${tag}`);
        } else {
          return yield* fail(
            step,
            `renaming to "${name}" answered ${answer.status} ${tagOf(answer.text)}`,
          );
        }
      }
      if (command.op === "remove") {
        const id = appOf(command.app);
        const answer = yield* call(HttpClientRequest.delete(`/v1/apps/${id}`));
        record({ step: step + 1, command, status: answer.status, tag: tagOf(answer.text) });
        if (id === builtIn.id) {
          if (answer.status < 400)
            return yield* fail(step, `deleting the built-in app answered ${answer.status}`);
        } else if (answer.status !== 200) {
          return yield* fail(
            step,
            `deleting ${model.get(id)?.name ?? "an app that does not exist"} answered ${answer.status} ${tagOf(answer.text)}`,
          );
        } else {
          model.delete(id);
        }
      }
      const listed = yield* list;
      const refused =
        model.size === before.size && [...model].every(([id, app]) => before.get(id) === app);
      const expected = [...model].map(([id, app]) => ({ id, ...app }));
      const sort = (apps: ReadonlyArray<{ readonly id: string }>) =>
        [...apps].sort((a, b) => a.id.localeCompare(b.id));
      if (JSON.stringify(sort(listed)) !== JSON.stringify(sort(expected)))
        return yield* fail(
          step,
          `${refused ? "after a call that changed nothing, " : ""}the listing is ${JSON.stringify(
            listed.map((app) => app.name),
          )} but the apps that exist are ${JSON.stringify(expected.map((app) => app.name))}`,
        );
    }
  }).pipe(Effect.scoped);

const calls = {
  create: "http local POST /v1/apps",
  "create without index.ts": "http local POST /v1/apps",
  get: "http local GET /v1/apps/:app",
  rename: "http local PATCH /v1/apps/:app/name",
  remove: "http local DELETE /v1/apps/:app",
} as const;

tests(declarations, {
  "agrees-with-model": property(
    { sequence: commands },
    ({ sequence }, context) =>
      run(sequence, (step) => {
        context.trace(step);
        context.reached(calls[step.command.op]);
        context.reached("http local GET /v1/apps");
        context.count(
          `${step.command.op} → ${step.status}${step.tag === "" ? "" : ` ${step.tag}`}`,
        );
      }),
    {
      seed,
      runs: 8,
      maxShrinks: 40,
      mustReach: Object.values(calls),
    },
  ),
});
