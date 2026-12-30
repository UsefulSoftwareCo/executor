import { Effect, FileSystem, Stream } from "effect";

export const spool = <E>(body: Stream.Stream<Uint8Array, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory("/spool", { recursive: true });
    const path = `/spool/${crypto.randomUUID()}`;
    yield* Effect.addFinalizer(() => fs.remove(path).pipe(Effect.ignore));
    yield* Stream.run(body, fs.sink(path));
    const size = Number((yield* fs.stat(path)).size);
    return { size, replay: fs.stream(path) };
  });
