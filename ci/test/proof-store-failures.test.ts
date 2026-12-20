import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { fileAttempts, putFile } from "../src/implementation/proof-publish.ts";
import { storeFailedError, storeFailureOf } from "../src/implementation/proof-store-failure.ts";
import declarations from "./proof-store-failures.verifies.ts";

const Answer = Schema.Literals([
  "204",
  "500",
  "502",
  "503",
  "429",
  "400",
  "403",
  "409",
  "transport",
]);
type Answer = typeof Answer.Type;
const transient = (answer: Answer) =>
  answer === "transport" || answer === "429" || answer.startsWith("5");

tests(declarations, {
  "a-file-upload-retries-only-a-transient-answer": property(
    { answers: Schema.Array(Answer).check(Schema.isBetweenLength(1, 6)) },
    ({ answers }) =>
      Effect.gen(function* () {
        let sent = 0;
        const client = HttpClient.make((request) => {
          const answer = answers[Math.min(sent, answers.length - 1)]!;
          sent += 1;
          if (answer === "transport")
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "reset" }),
              }),
            );
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(answer === "204" ? null : `{"error":"answer ${answer}"}`, {
                status: Number(answer),
              }),
            ),
          );
        });
        const outcome = yield* putFile(
          client,
          HttpClientRequest.put("https://store.invalid/api/bundles/t/files/index.html"),
          "index.html",
        ).pipe(Effect.result);
        const seen = Array.from(
          { length: fileAttempts },
          (_, index) => answers[Math.min(index, answers.length - 1)]!,
        );
        const decisive = seen.findIndex((answer) => !transient(answer));
        const tried = decisive === -1 ? fileAttempts : decisive + 1;
        expect(sent).toBe(tried);
        if (decisive !== -1 && seen[decisive] === "204") {
          expect(outcome._tag).toBe("Success");
          return;
        }
        expect(outcome._tag).toBe("Failure");
        const failure = outcome._tag === "Failure" ? outcome.failure : undefined;
        expect(failure?._tag).toBe(decisive === -1 ? "StoreUnavailable" : "PublishFailed");
        expect(failure?.message).toContain("index.html");
      }),
  ),
  "a-store-failure-names-its-request": property(
    {
      requestId: Schema.String.check(Schema.isMinLength(1)),
      method: Schema.Literals(["GET", "POST", "PUT"]),
      route: Schema.Literals(["create", "upload", "seal", "serve", "contract"]),
      token: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{20,43}$/u)),
      file: Schema.Literals(["index.html", "items/a b.png", "gate-report.json"]),
      cause: Schema.String,
    },
    ({ requestId, method, route, token, file, cause }) =>
      Effect.sync(() => {
        const encoded = file.split("/").map(encodeURIComponent).join("/");
        const pathname = {
          create: "/api/bundles",
          upload: `/api/bundles/${token}/files/${encoded}`,
          seal: `/api/bundles/${token}/seal`,
          serve: `/b/${token}/${encoded}`,
          contract: "/contract",
        }[route];
        const failure = storeFailureOf({ requestId, method, pathname, cause });
        expect(failure.status).toBe(500);
        expect(failure.body).toEqual({ error: storeFailedError, requestId });
        expect(failure.log.requestId).toBe(requestId);
        expect(failure.log.cause).toBe(cause);
        expect(failure.log.operation).toBe(
          {
            create: "create a bundle",
            upload: "upload a file",
            seal: "seal a bundle",
            serve: "serve a proof file",
            contract: "read the contract",
          }[route],
        );
        const named = route === "upload" || route === "serve";
        expect("file" in failure.log ? failure.log.file : undefined).toBe(named ? file : undefined);
        expect(JSON.stringify(failure.log)).not.toContain(token);
      }),
  ),
});
