import { createServer } from "node:net";
import { Effect, FileSystem, Path, Redacted, Schema } from "effect";
import {
  JourneyStepFailed,
  ServiceRegistration,
  type ServiceHandle,
} from "../contracts/journey.ts";
import { LocalKeys } from "../contracts/local.ts";

const failed = (step: string, detail: string) =>
  new JourneyStepFailed({ surface: "cli", step, detail });

export const serviceHandle = (dataDirectory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const read = <A>(file: string, schema: Schema.Codec<A, string>, step: string) =>
      fs.readFileString(path.join(dataDirectory, file)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.mapError(() => failed(step, `${file} in the service's data directory is missing`)),
      );
    return {
      dataDirectory,
      registration: read(
        "server.json",
        Schema.fromJsonString(ServiceRegistration),
        "read the background service's registration",
      ),
      apiKey: read("keys.json", Schema.fromJsonString(LocalKeys), "read the saved API key").pipe(
        Effect.map((keys) => Redacted.make(keys.apiKey)),
      ),
    } satisfies ServiceHandle;
  });

export const freePort = Effect.callback<number, JourneyStepFailed>((resume) => {
  const server = createServer();
  server.once("error", (error) => resume(Effect.fail(failed("find a free port", error.message))));
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});
