import { Effect, Logger, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { appDomainControl } from "../src/infrastructure/app-domains.ts";

class CoordinatorUnreachable extends Schema.TaggedError<CoordinatorUnreachable>()(
  "CoordinatorUnreachable",
  {},
) {}

const secret = "c".repeat(64);
const logged: Array<{ readonly level: string; readonly message: string }> = [];

const control = appDomainControl(
  {
    getByName: () => ({
      resume: () => Effect.fail(new CoordinatorUnreachable()),
      drain: () => Effect.die(new TypeError(`the stub for ${secret} could not be reached`)),
    }),
  },
  Effect.succeed(Redacted.make(secret)),
);

const answer = (operation: "resume" | "drain", bearer: string) =>
  Effect.gen(function* () {
    const response = yield* control(operation).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(`https://api.internal/api/internal/app-domains/${operation}`, {
            method: "POST",
            headers: { authorization: `Bearer ${bearer}` },
          }),
        ),
      ),
    );
    const web = HttpServerResponse.toWeb(response);
    return { status: web.status, body: yield* Effect.promise(() => web.text()) };
  });

const program = Effect.gen(function* () {
  const resume = yield* answer("resume", secret);
  const drain = yield* answer("drain", secret);
  const wrongBearer = yield* answer("resume", "w".repeat(64));
  return { resume, drain, wrongBearer, logged };
}).pipe(
  Effect.provide(
    Logger.layer([
      Logger.make(({ logLevel, message }) =>
        logged.push({
          level: String(logLevel),
          message: Array.isArray(message) ? message.map(String).join(" ") : String(message),
        }),
      ),
    ]),
  ),
);

Effect.runPromise(program).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 3000));
    process.exit(1);
  },
);
