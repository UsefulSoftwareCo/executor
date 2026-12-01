/**
 * Not one of the example apps: the platform's own check that an app's files take a large file
 * written in pieces, as a sink or as appends, without copying it at every piece. The same cases
 * are tools too, so a scenario on a host can run them, with a body of unknown length larger
 * than one upload part, and `plant` and `look` let a scenario check that another app's code
 * never reaches these files.
 */
import { Access, Settings } from "apps";
import { Config, Effect, FileSystem, Layer, Schema, Stream } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const MiB = 1024 * 1024;
const piece = (i: number) => new Uint8Array(64 * 1024).fill(i % 251);

const Exercised = Schema.Struct({ how: Schema.String, size: Schema.Finite, ok: Schema.Boolean });

const exercise = (how: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const name = `/exercise-${how}.bin`;
    if (how === "range") {
      yield* fs.writeFile(name, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
      yield* fs.writeFile(name, new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]), {
        flag: "a",
      });
      const chunks = yield* Stream.runCollect(fs.stream(name, { offset: 5, bytesToRead: 10 }));
      const bytes = chunks.flatMap((chunk) => [...chunk]);
      yield* fs.remove(name);
      return { how, size: bytes.length, ok: bytes.every((byte, i) => byte === i + 5) };
    }
    const size =
      how === "unknown-length"
        ? 20 * MiB + 123
        : how === "sink-small"
          ? 256 * 1024
          : how === "append-small"
            ? MiB
            : 8 * MiB;
    const at = (offset: number) =>
      how === "unknown-length" ? (offset * 7) % 251 : Math.floor(offset / (64 * 1024)) % 251;
    const pieceAt = (start: number) => {
      const bytes = new Uint8Array(Math.min(64 * 1024, size - start));
      for (let i = 0; i < bytes.length; i++) bytes[i] = at(start + i);
      return bytes;
    };
    const starts = Array.from({ length: Math.ceil(size / (64 * 1024)) }, (_, i) => i * 64 * 1024);
    if (how === "append" || how === "append-small") {
      yield* fs.writeFile(name, new Uint8Array());
      for (const start of starts) yield* fs.writeFile(name, pieceAt(start), { flag: "a" });
    } else yield* Stream.run(Stream.fromIterable(starts).pipe(Stream.map(pieceAt)), fs.sink(name));
    const back = yield* fs.readFile(name);
    yield* fs.remove(name);
    return {
      how,
      size: back.length,
      ok: back.length === size && back.every((b, i) => b === at(i)),
    };
  });

class Refused extends Schema.TaggedError<Refused>()("Refused", { reason: Schema.String }) {}

const Tools = Toolkit.make(
  Tool.make("exercise", {
    description: "Write a file in one of the ways an app may, read it back and remove it",
    parameters: Schema.Struct({
      how: Schema.Literals([
        "sink-small",
        "sink",
        "append",
        "append-small",
        "range",
        "unknown-length",
      ]),
    }),
    success: Exercised,
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("big", {
    description:
      "Write one file of this many MiB with one writeFile, read it back with one readFile",
    parameters: Schema.Struct({ mib: Schema.Finite }),
    success: Schema.Struct({ size: Schema.Finite, ok: Schema.Boolean }),
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("burst", {
    description: "Write the same file again and again at once, and say what each write got",
    parameters: Schema.Struct({ count: Schema.Finite }),
    success: Schema.Array(Schema.String),
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("long_append", {
    description: "Append 64 KiB pieces to one file until it holds 8 MiB, marking each piece",
    success: Schema.String,
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("progress", {
    description: "How far long_append got, and what error it saw",
    success: Schema.Struct({
      marked: Schema.Finite,
      size: Schema.NullOr(Schema.Finite),
      error: Schema.NullOr(Schema.String),
    }),
    dependencies: [FileSystem.FileSystem],
  }).annotate(Tool.Readonly, true),
  Tool.make("write_then_wait", {
    description: "Write a small file, then keep the call open for a second and a half",
    success: Schema.String,
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("plant", {
    description: "Write a secret into this app's files",
    parameters: Schema.Struct({ secret: Schema.String }),
    success: Schema.String,
    dependencies: [FileSystem.FileSystem],
  }),
  Tool.make("greet", {
    description: "Read the GREETING setting twice",
    success: Schema.Struct({ first: Schema.String, second: Schema.String }),
  }).annotate(Tool.Readonly, true),
  Tool.make("signed", {
    description: "Reads the WEBHOOK_SECRET setting, which has no value",
    success: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("break", {
    description: "Dies, as old code meeting a renamed column would",
    success: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("refuse", {
    description: "Fails with a declared failure",
    success: Schema.String,
    failure: Refused,
  }).annotate(Tool.Readonly, true),
  Tool.make("look", {
    description: "Read this app's secret back and list its root",
    success: Schema.Struct({ secret: Schema.String, root: Schema.Array(Schema.String) }),
    dependencies: [FileSystem.FileSystem],
  }).annotate(Tool.Readonly, true),
);

const ToolsLive = Tools.toLayer({
  exercise: ({ how }) => Effect.orDie(exercise(how)),
  big: ({ mib }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const bytes = new Uint8Array(mib * MiB);
      for (let i = 0; i < bytes.length; i += 4096) bytes[i] = (i / 4096) % 251;
      yield* fs.writeFile("/big-one.bin", bytes);
      const back = yield* fs.readFile("/big-one.bin");
      yield* fs.remove("/big-one.bin");
      let same = back.length === bytes.length;
      for (let i = 0; same && i < bytes.length; i += 4096) same = back[i] === bytes[i];
      return { size: back.length, ok: same };
    }).pipe(Effect.orDie),
  burst: ({ count }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const seen: Array<string> = [];
      for (let i = 0; i < count; i++)
        seen.push(
          yield* fs.writeFileString("/burst.txt", `write ${i}`).pipe(
            Effect.as("ok"),
            Effect.catch((error) => Effect.succeed(`${error._tag}: ${error.message}`)),
          ),
        );
      return seen;
    }),
  long_append: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory("/progress", { recursive: true });
      yield* fs.writeFile("/long.bin", new Uint8Array());
      const piece = new Uint8Array(64 * 1024).fill(5);
      for (let i = 1; i <= 128; i++) {
        yield* fs.writeFile("/long.bin", piece, { flag: "a" });
        yield* fs.writeFileString(`/progress/${String(i).padStart(3, "0")}`, String(Date.now()));
      }
      return "done";
    }).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
          Effect.as(
            fs.writeFileString("/progress-error.txt", `${error._tag}: ${error.message}`),
            "failed",
          ),
        ).pipe(Effect.orDie),
      ),
    ),
  progress: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const marked = yield* fs.readDirectory("/progress").pipe(
        Effect.map((names) => names.length),
        Effect.orElseSucceed(() => 0),
      );
      const size = yield* fs.stat("/long.bin").pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => null),
      );
      const error = yield* fs
        .readFileString("/progress-error.txt")
        .pipe(Effect.orElseSucceed(() => null));
      return { marked, size, error };
    }),
  write_then_wait: () =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
      fs
        .writeFileString("/waited.txt", "waited")
        .pipe(Effect.andThen(Effect.sleep("1500 millis")), Effect.as("waited")),
    ).pipe(Effect.orDie),
  plant: ({ secret }) =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
      Effect.as(fs.writeFileString("/secret.txt", secret), "planted"),
    ).pipe(Effect.orDie),
  greet: () =>
    Effect.orDie(
      Effect.all({ first: Config.String("GREETING"), second: Config.String("GREETING") }),
    ),
  signed: () => Effect.orDie(Effect.map(Config.Redacted("WEBHOOK_SECRET"), () => "signed")),
  break: () => Effect.die(new Error("no such column: name")),
  refuse: () => Effect.fail(new Refused({ reason: "not today" })),
  look: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        secret: yield* fs.readFileString("/secret.txt"),
        root: [...(yield* fs.readDirectory("/"))].sort(),
      };
    }).pipe(Effect.orDie),
});

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "files",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const Write = HttpRouter.add(
  "POST",
  "/write",
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const how = new URL(
      (yield* HttpServerRequest.HttpServerRequest).url,
      "http://app",
    ).searchParams.get("how");
    const pieces = (8 * MiB) / (64 * 1024);
    if (how === "range") {
      yield* fs.writeFile("/small.bin", new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
      yield* fs.writeFile("/small.bin", new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]), {
        flag: "a",
      });
      const chunks = yield* Stream.runCollect(
        fs.stream("/small.bin", { offset: 5, bytesToRead: 10 }),
      );
      const bytes = chunks.flatMap((chunk) => [...chunk]);
      return HttpServerResponse.jsonUnsafe({
        size: bytes.length,
        ok: bytes.every((byte, i) => byte === i + 5),
      });
    }
    if (how === "body") {
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* Stream.run(request.stream, fs.sink("/big.bin"));
      const back = yield* fs.readFile("/big.bin");
      return HttpServerResponse.jsonUnsafe({
        size: back.length,
        ok: back.every((byte) => byte === 120),
      });
    }
    if (how === "sink") {
      yield* Stream.run(
        Stream.fromIterable(Array.from({ length: pieces }, (_, i) => piece(i))),
        fs.sink("/big.bin"),
      );
    } else {
      yield* fs.writeFile("/big.bin", new Uint8Array());
      for (let i = 0; i < pieces; i++) yield* fs.writeFile("/big.bin", piece(i), { flag: "a" });
    }
    const back = yield* fs.readFile("/big.bin");
    const ok =
      back.length === 8 * MiB &&
      back.every((byte, at) => byte === Math.floor(at / (64 * 1024)) % 251);
    return HttpServerResponse.jsonUnsafe({ size: back.length, ok });
  }).pipe(Effect.orDie),
);

const Broken = HttpRouter.add("GET", "/broken", Effect.die(new Error("the route broke")));

Settings.declare({ WEBHOOK_SECRET: Settings.secret("Webhook signing secret") });
Access.declare({ public: ["/hook"] });

const readSecret = Effect.orDie(
  Effect.map(Config.Redacted("WEBHOOK_SECRET"), () => HttpServerResponse.text("signed")),
);
const Hook = HttpRouter.add("POST", "/hook", readSecret);
const MemberSecret = HttpRouter.add("GET", "/secret", readSecret);

export const app = Layer.mergeAll(Write, Broken, Hook, MemberSecret, Mcp);
