import { WorkerdStopped } from "@executor-js/sdk/node";
import { Effect, Schema } from "effect";
import { StartupFailed } from "../contracts/startup.ts";

const lastLines = 10;
const longestLine = 300;

const withoutSecrets = (line: string) =>
  line
    .replace(/:\/\/[^\s/]+@/gu, "://[redacted]@")
    .replace(/\b([Bb]earer|[Bb]asic)\s+(?=\S*[A-Z\d=])\S+/gu, "$1 [redacted]")
    .replace(/[\w+=-]{40,}/gu, "[redacted]");

export const nameStoppedHelper =
  (log: string) =>
  <A, E, R>(start: Effect.Effect<A, E, R>) =>
    start.pipe(
      Effect.mapError((error) =>
        Schema.is(WorkerdStopped)(error)
          ? new StartupFailed({
              stage: "runtime",
              helper: {
                exitCode: error.exitCode,
                signal: error.signal,
                output: error.stderr
                  .split(/\r?\n/u)
                  .map((line) => withoutSecrets(line.trimEnd()).slice(0, longestLine))
                  .filter((line) => line !== "")
                  .slice(-lastLines),
                log,
              },
            })
          : error,
      ),
    );
