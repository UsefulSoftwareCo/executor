import { createSocket } from "node:dgram";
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

const reserveUntilExit = (port: number) =>
  Effect.callback<number, JourneyStepFailed>((resume) => {
    const reservation = createSocket("udp4");
    reservation.once("error", (error) => {
      reservation.close();
      resume(Effect.fail(failed("reserve a port", error.message)));
    });
    reservation.bind({ address: "127.0.0.1", port, exclusive: true }, () => {
      reservation.unref();
      resume(Effect.succeed(port));
    });
  });

const canListen = (port: number) =>
  Effect.callback<number, JourneyStepFailed>((resume) => {
    const server = createServer();
    server.once("error", (error) => resume(Effect.fail(failed("find a free port", error.message))));
    server.listen(port, "127.0.0.1", () => server.close(() => resume(Effect.succeed(port))));
  });

const belowSystemPorts = { first: 20_000, count: 10_000 };
let asked = process.pid;

export const freePort = Effect.suspend(() => {
  asked += 1;
  return reserveUntilExit(belowSystemPorts.first + (asked % belowSystemPorts.count)).pipe(
    Effect.flatMap(canListen),
  );
}).pipe(Effect.retry({ times: 100 }));
