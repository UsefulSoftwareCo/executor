import { Clock, Effect, Result, Schema } from "effect";
import { readAppDirectory } from "./app-source.ts";
import { standIn, theGitHub, until } from "./pull-requests.ts";

export const appDirectory = "packages/apps-next/test-apps/pull-request-events";
export const eventName = "pull_request.opened";

export const eventApp = (github: string) =>
  Effect.map(readAppDirectory(appDirectory), (files) =>
    files.map((file) =>
      file.path === "providers.ts" ? { ...file, content: standIn(github) } : file,
    ),
  );

export const deliveryIdOf = (headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).find(([name]) => name.toLowerCase() === "x-github-delivery")?.[1];

export const githubDeliveries = Effect.gen(function* () {
  const gh = yield* theGitHub;
  const registered = (login: "asha" | "bo", seconds = 90) =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + seconds * 1000;
      const attempts: Array<string> = [];
      for (;;) {
        const read = yield* Effect.result(gh.hooksOf(login));
        if (Result.isSuccess(read) && read.success.length > 0) return read.success[0]!;
        attempts.push(
          Result.isSuccess(read) ? "no hook yet" : `the read failed: ${String(read.failure)}`,
        );
        if ((yield* Clock.currentTimeMillis) > deadline)
          return yield* Effect.fail(
            new Error(
              `${login}'s link hook registered no GitHub hook in ${seconds} s; reads: ${[...new Set(attempts)].join("; ")} (${attempts.length} reads)`,
            ),
          );
        yield* Effect.sleep("2 seconds");
      }
    });
  const sent = (login: "asha" | "bo", hook: number, title: string) =>
    until(
      Effect.flatMap(gh.deliveries, (all) => {
        const found = all.find(
          (entry) =>
            entry.hook_id === hook &&
            entry.request !== undefined &&
            entry.request.body.includes(JSON.stringify(title)),
        );
        const id = found?.request === undefined ? undefined : deliveryIdOf(found.request.headers);
        return found?.request === undefined || id === undefined
          ? Effect.fail(`GitHub has not sent ${login}'s "${title}" with its delivery id yet`)
          : Effect.succeed({ headers: found.request.headers, body: found.request.body, id });
      }),
    );
  const opened = (login: "asha" | "bo", hook: number, title: string) =>
    Effect.flatMap(gh.open(login, title), (pull) =>
      Effect.map(sent(login, hook, title), (delivery) => ({ ...delivery, url: pull.html_url })),
    );
  return { ...gh, registered, opened };
});

export const Seen = Schema.Array(
  Schema.Struct({ title: Schema.String, url: Schema.String, action: Schema.String }),
);
