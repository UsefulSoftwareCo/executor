import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, DateTime, Effect, FileSystem, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import {
  isShown,
  scoreboardSourceVersion,
  sourceKinds,
  type StoredSource,
} from "../contracts/scoreboard.ts";
import { adapt, adapting } from "../implementation/scoreboard/adapters.ts";
import { boardFrom, renderedFiles } from "../implementation/scoreboard/page.ts";
import {
  RecordUnreadable,
  forEachSource,
  readSources,
  writeSource,
} from "../implementation/scoreboard/store.ts";
import {
  loadDirect,
  removeDirect,
  publishThroughStore,
  pullDirect,
  pullThroughStore,
} from "../implementation/scoreboard/remote.ts";
import { proofStoreOrigin } from "../contracts/proof-store.ts";
import { scoreboardPageUrl } from "../contracts/scoreboard-store.ts";
import { FetchHttpClient } from "effect/http";

const records = Flag.String("records").pipe(
  Flag.withDescription("The directory of source records the scoreboard reads"),
);

const render = Command.make(
  "render",
  {
    records,
    out: Flag.String("out").pipe(Flag.withDescription("Where to write the static pages")),
  },
  ({ records, out }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const reading = adapting();
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* forEachSource(records, (source) => {
        if (isShown(source, now)) reading.add(source);
      });
      const board = boardFrom(reading.adapted(), now);
      for (const [name, html] of renderedFiles(board)) {
        const file = path.join(out, name);
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, html);
      }
      const counted = board.samples.filter((sample) => sample.excluded === null).length;
      yield* Console.log(
        `Rendered ${out}/index.html from ${board.sources.length} records: ${counted} of ${board.samples.length} timed runs counted, ${board.observations.length} results compared, ${board.events.length} disagreements, ${board.refused.length} records refused.`,
      );
      for (const entry of board.refused)
        yield* Console.log(`  refused ${entry.source.id}: ${entry.why}`);
    }),
).pipe(Command.withDescription("Render the scoreboard from its records to static files"));

const Json = Schema.fromJsonString(Schema.Unknown);

const add = Command.make(
  "add",
  {
    records,
    kind: Flag.Literals("kind", sourceKinds),
    file: Flag.String("file").pipe(
      Flag.withDescription("A JSON record, or JSON lines for flake events"),
    ),
    id: Flag.String("id").pipe(
      Flag.withDescription("A name for the record, unique within its kind"),
    ),
    ref: Flag.String("ref").pipe(Flag.withDescription("The ref the run was on"), Flag.optional),
  },
  ({ records, kind, file, id, ref }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const text = yield* fs.readFileString(file);
      const lines = file.endsWith(".jsonl")
        ? text.split("\n").filter((line) => line.trim() !== "")
        : [text];
      const addedAt = DateTime.formatIso(yield* DateTime.now);
      for (const [index, line] of lines.entries()) {
        const body = yield* Schema.decodeUnknownEffect(Json)(line).pipe(
          Effect.mapError((error) => new RecordUnreadable({ file, detail: error.message })),
        );
        const name = lines.length === 1 ? id : `${id}-${index + 1}`;
        const source: StoredSource = {
          schema: scoreboardSourceVersion,
          kind,
          id: name,
          origin: { file, imported: "no" },
          ref: Option.getOrNull(ref),
          addedAt,
          body,
        };
        const refused = adapt([source]).refused;
        if (refused.length > 0)
          return yield* new RecordUnreadable({ file, detail: refused[0]!.why });
        yield* Console.log(`Added ${yield* writeSource(records, source)}`);
      }
    }),
).pipe(
  Command.withDescription(
    "Add a run's record to the scoreboard's records, refusing one no adapter can read",
  ),
);

const store = Flag.String("store").pipe(
  Flag.withDescription("The store's origin"),
  Flag.withDefault(proofStoreOrigin),
);
const direct = Flag.Boolean("direct").pipe(
  Flag.withDescription(
    "Go to the bucket with the store's Cloudflare credential (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN) instead of through the store with this run's identity",
  ),
  Flag.withDefault(false),
);

const pull = Command.make(
  "pull",
  {
    out: Flag.String("out").pipe(Flag.withDescription("The records directory to write")),
    store,
    direct,
  },
  ({ out, store, direct }) =>
    Effect.gen(function* () {
      const save = (source: StoredSource) => writeSource(out, source);
      const { pulled, stored } = direct
        ? yield* pullDirect(save)
        : yield* pullThroughStore(store, save);
      yield* Console.log(`Pulled ${pulled} of ${stored} records into ${out}.`);
    }),
).pipe(
  Command.withDescription(
    "Copy the records the scoreboard shows from the store into a records directory",
  ),
);

const load = Command.make("load", { records }, ({ records }) =>
  Effect.gen(function* () {
    const sources = yield* readSources(records);
    const result = yield* loadDirect(sources);
    yield* Console.log(
      `Loaded ${result.loaded} records into the store; ${result.already} were there already.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Operator only: put a records directory's records into the store with its Cloudflare credential, leaving records already there untouched",
  ),
);

const remove = Command.make(
  "remove",
  {
    kind: Flag.Literals("kind", sourceKinds),
    id: Flag.String("id").pipe(Flag.withDescription("The record's name within its kind")),
  },
  ({ kind, id }) =>
    Effect.gen(function* () {
      yield* Console.log(`Removed ${yield* removeDirect(kind, id)} from the store.`);
    }),
).pipe(
  Command.withDescription(
    "Operator only: remove one record from the store with its Cloudflare credential, such as a rehearsal's",
  ),
);

const pageFiles = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = (yield* fs.readDirectory(directory, { recursive: true }))
      .filter((name) => name.endsWith(".html"))
      .toSorted();
    return yield* Effect.forEach(names, (name) =>
      fs
        .readFileString(path.join(directory, name))
        .pipe(Effect.map((html) => [name.split(path.sep).join("/"), html] as const)),
    );
  });

const publish = Command.make(
  "publish",
  {
    site: Flag.String("site").pipe(Flag.withDescription("The rendered pages to publish")),
    store,
  },
  ({ site, store }) =>
    Effect.gen(function* () {
      const files = yield* pageFiles(site);
      const render = yield* publishThroughStore(store, files);
      yield* Console.log(
        `Published render ${render} (${files.length} pages); it is served at ${scoreboardPageUrl}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Upload rendered pages to the store and make them the page served behind sign-in",
  ),
);

const scoreboard = Command.make("scoreboard").pipe(
  Command.withDescription("The CI scoreboard: requirements against recorded runs"),
  Command.withSubcommands([render, add, pull, load, publish, remove]),
);

NodeRuntime.runMain(
  Command.run(scoreboard, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provide(FetchHttpClient.layer),
    Effect.catchTag(["RecordUnreadable", "StoreRefused"], (error) =>
      Console.error(error.message).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        ),
      ),
    ),
  ),
);
