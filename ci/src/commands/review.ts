import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import {
  ReviewChange,
  ReviewCommand,
  ReviewDescription,
  ReviewExchange,
  ReviewInputInvalid,
  ReviewJourneyResult,
  reviewFiles,
} from "../contracts/review.ts";
import {
  type JourneyEvidence,
  renderEvidenceIndex,
  renderReview,
} from "../implementation/review-page.ts";

const readJson = <A, I>(file: string, schema: Schema.Codec<A, I>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file);
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError((error) => new ReviewInputInvalid({ file, detail: error.message })),
    );
  });

const optional = <A, E, R>(file: string, read: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return (yield* fs.exists(file)) ? Option.some(yield* read) : Option.none<A>();
  });

const readJourney = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const at = (file: string) => path.join(directory, file);
    const result = yield* optional(
      at("result.json"),
      readJson(at("result.json"), ReviewJourneyResult),
    );
    const commands = yield* optional(
      at("commands.json"),
      readJson(at("commands.json"), Schema.Array(ReviewCommand)),
    );
    const transcript = yield* optional(
      at("transcript.txt"),
      fs.readFileString(at("transcript.txt")),
    );
    const exchanges = yield* optional(
      at("http.json"),
      readJson(at("http.json"), Schema.Array(ReviewExchange)),
    );
    const shots = (yield* fs.exists(at("checkpoints")))
      ? (yield* fs.readDirectory(at("checkpoints")))
          .filter((name) => name.endsWith(".png"))
          .map((name) => name.slice(0, -4))
      : [];
    const trees: Record<string, string> = {};
    for (const shot of shots) {
      const tree = yield* optional(
        at(`checkpoints/${shot}.aria.yml`),
        fs.readFileString(at(`checkpoints/${shot}.aria.yml`)),
      );
      if (Option.isSome(tree)) trees[shot] = tree.value;
    }
    return {
      result: Option.getOrUndefined(result),
      commands: Option.getOrElse(commands, () => []),
      transcript: Option.getOrUndefined(transcript),
      exchanges: Option.getOrElse(exchanges, () => []),
      checkpoints: shots,
      trees,
      failureShown: yield* fs.exists(at("failure.png")),
    } satisfies JourneyEvidence;
  });

const render = (options: { readonly bundle: string; readonly out: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bundle = path.resolve(options.bundle);
    const out = path.resolve(options.out);
    const description = yield* readJson(
      path.join(bundle, reviewFiles.description),
      ReviewDescription,
    );
    const change = yield* readJson(path.join(bundle, reviewFiles.change), ReviewChange);
    const patch = yield* fs.readFileString(path.join(bundle, change.patch));
    const surfaceDiff = yield* fs.readFileString(path.join(bundle, change.surfaceDiff));
    const journeys: Record<string, Record<string, JourneyEvidence>> = {};
    for (const run of change.runs) {
      const runRoot = path.join(bundle, run.journeys);
      const found: Record<string, JourneyEvidence> = {};
      journeys[run.id] = found;
      if (!(yield* fs.exists(runRoot))) continue;
      for (const name of yield* fs.readDirectory(runRoot)) {
        if (!(yield* fs.exists(path.join(runRoot, name, "result.json")))) continue;
        found[name] = yield* readJourney(path.join(runRoot, name));
      }
    }
    const rendered = renderReview({ description, change, patch, surfaceDiff, journeys });

    yield* fs.remove(out, { recursive: true, force: true });
    yield* fs.makeDirectory(path.join(out, reviewFiles.evidence), { recursive: true });
    const kept: Array<string> = [];
    const keep = (from: string, to: string) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(from))) return;
        yield* fs.makeDirectory(path.dirname(path.join(out, to)), { recursive: true });
        yield* fs.copyFile(from, path.join(out, to));
        if (to.startsWith(`${reviewFiles.evidence}/`))
          kept.push(to.slice(reviewFiles.evidence.length + 1));
      });
    for (const run of change.runs)
      for (const [name, evidence] of Object.entries(journeys[run.id] ?? {})) {
        const side = run.id;
        const from = path.join(bundle, run.journeys, name);
        for (const file of reviewFiles.keptFromJourney)
          yield* keep(path.join(from, file), `${reviewFiles.evidence}/${side}/${name}/${file}`);
        for (const checkpoint of evidence.checkpoints)
          for (const extension of ["png", "aria.yml"])
            yield* keep(
              path.join(from, "checkpoints", `${checkpoint}.${extension}`),
              `${reviewFiles.evidence}/${side}/${name}/${checkpoint}.${extension}`,
            );
      }
    yield* keep(path.join(bundle, change.patch), "change.patch");
    yield* keep(path.join(bundle, change.patch), `${reviewFiles.evidence}/change.patch`);
    yield* keep(path.join(bundle, change.surfaceDiff), `${reviewFiles.evidence}/surface.diff`);
    yield* keep(
      path.join(bundle, reviewFiles.description),
      `${reviewFiles.evidence}/${reviewFiles.description}`,
    );
    yield* keep(
      path.join(bundle, reviewFiles.change),
      `${reviewFiles.evidence}/${reviewFiles.change}`,
    );
    const verdict = {
      verdict: rendered.verdict,
      gaps: rendered.gaps,
      failures: rendered.failures,
    };
    yield* fs.writeFileString(
      path.join(out, reviewFiles.evidence, reviewFiles.verdict),
      `${JSON.stringify(verdict, null, 2)}\n`,
    );
    kept.push(reviewFiles.verdict);
    yield* fs.writeFileString(
      path.join(out, reviewFiles.evidence, "index.html"),
      renderEvidenceIndex(description.title, kept.toSorted()),
    );
    yield* fs.writeFileString(path.join(out, reviewFiles.page), rendered.html);
    yield* Console.log(
      `review: ${rendered.verdict}, ${rendered.failures.length} failed, ${rendered.gaps.length} not captured; wrote ${path.join(out, reviewFiles.page)}`,
    );
  });

const renderCommand = Command.make("render", {
  bundle: Flag.Directory("bundle").pipe(
    Flag.withDescription(
      `Review bundle: ${reviewFiles.description}, ${reviewFiles.change}, and the patch, contract diff and journey evidence it names`,
    ),
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription("Directory to write the page and its evidence to; replaced"),
  ),
}).pipe(
  Command.withDescription(
    "Render a review page from a bundle of evidence and a description of the change",
  ),
  Command.withHandler(render),
);

NodeRuntime.runMain(
  Command.run(Command.make("review").pipe(Command.withSubcommands([renderCommand])), {
    version: "0.0.0",
  }).pipe(Effect.provide(NodeServices.layer)),
);
