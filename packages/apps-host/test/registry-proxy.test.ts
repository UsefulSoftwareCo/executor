import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { registryProxy } from "../src/node/registry-proxy.ts";
import { droppingRegistry, whole } from "../testing/dropping-registry.ts";
import declarations from "./registry-proxy.verifies.ts";

const answerTo = async (url: string) => {
  try {
    const answer = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    return { status: answer.status, text: await answer.text().catch(() => "cut off") };
  } catch (error) {
    return { status: 0, text: String(error) };
  }
};
const ask = (url: string) => Effect.promise(() => answerTo(url));

tests(declarations, {
  "a-dropped-answer-fails-one-request": property(
    {
      type: Schema.Literals(["application/json", "application/octet-stream"]),
      length: Schema.Literals(["named", "chunked"]),
    },
    ({ type, length }) =>
      Effect.gen(function* () {
        const registry = yield* droppingRegistry;
        const proxy = yield* registryProxy(registry.url);
        const query = `type=${encodeURIComponent(type)}&length=${length}`;
        const unfinished = { status: 502, text: "The package registry's answer did not finish." };
        expect(
          type === "application/json"
            ? [unfinished]
            : [unfinished, { status: 200, text: "cut off" }],
        ).toContainEqual(yield* ask(`${proxy.url}dropped.tgz?${query}`));
        expect(proxy.refused()).toEqual([
          `GET /dropped.tgz?${query}: The package registry's answer did not finish.`,
        ]);
        expect(yield* ask(`${proxy.url}whole?${query}`)).toEqual({ status: 200, text: whole });
      }).pipe(Effect.scoped),
    {
      runs: 4,
      regressions: {
        "a package's metadata cut off": { type: "application/json", length: "named" },
      },
    },
  ),
});
