import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Effect, Fiber, FileSystem, Option } from "effect";
import { pageFileOf, type BuiltPage, type PageFile } from "../src/node/page-build.ts";
import { PageStore, localPageStore } from "../src/node/page-serve.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const pageOf = (files: ReadonlyArray<PageFile>): BuiltPage => ({
  files,
  menubar: false,
  icon: null,
  warnings: [],
  builtBy: "prebuilt",
  installMs: 0,
  buildMs: 0,
  contentAddressed: [],
});

const program = Effect.gen(function* () {
  const store = yield* PageStore;
  const app = "app_staging";
  const [kept, publishing, retired] = ["bld_kept", "bld_publishing", "bld_retired"];
  yield* store.put(app, kept, pageOf([pageFileOf("index.html", bytes("kept"))]));
  yield* store.put(app, retired, pageOf([pageFileOf("index.html", bytes("retired"))]));

  const firstStaged = yield* Deferred.make<void>();
  const resume = yield* Deferred.make<void>();
  const held: PageFile = {
    path: "assets/held.js",
    size: 4,
    read: Deferred.succeed(firstStaged, undefined).pipe(
      Effect.andThen(Deferred.await(resume)),
      Effect.as(bytes("held")),
    ),
  };
  const publication = yield* store
    .put(app, publishing, pageOf([pageFileOf("index.html", bytes("publishing")), held]))
    .pipe(Effect.result, Effect.forkChild);
  yield* Deferred.await(firstStaged);
  const retention = yield* store.retain(app, [kept, publishing]).pipe(Effect.result);
  yield* Deferred.succeed(resume, undefined);
  const published = yield* Fiber.join(publication);

  const text = (build: string, file: string) =>
    store.read(app, build, file).pipe(
      Effect.map((read) => (Option.isSome(read) ? new TextDecoder().decode(read.value) : null)),
      Effect.orElseSucceed(() => null),
    );
  return {
    retention: retention._tag,
    published: published._tag,
    manifest: Option.isSome(
      yield* store.manifest(app, publishing).pipe(Effect.orElseSucceed(Option.none)),
    ),
    index: yield* text(publishing, "index.html"),
    held: yield* text(publishing, "assets/held.js"),
    kept: yield* text(kept, "index.html"),
    retired: yield* text(retired, "index.html"),
  };
});

Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-page-staging-" });
    return yield* program.pipe(Effect.provide(localPageStore(directory)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
).then((observed) => console.log(JSON.stringify(observed)));
