import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { appCode } from "../src/worker/app-code.ts";
import declarations from "./app-code.verifies.ts";

type Options = Parameters<typeof appCode>[0];

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const outbound = { name: "outbound" } as unknown as Options["globalOutbound"];
const tail = { name: "tail" } as unknown as Options["globalOutbound"];

const codeFor = (options: {
  readonly cpuMs: number | undefined;
  readonly measured: boolean;
  readonly vendored: boolean;
}) =>
  appCode({
    stored: {
      mainModule: "app.js",
      modules: { "app.js": "export default {}" },
      url: "https://app.example",
      vendor: options.vendored ? "vendor" : null,
    },
    shared: options.vendored ? { "vendor/effect.js": "export {}" } : {},
    env: { EXECUTOR_APP_ID: "app" } as unknown as Options["env"],
    globalOutbound: outbound,
    tail: options.measured ? tail : undefined,
    cpuMs: options.cpuMs,
  });

const inputs = {
  cpuMs: choose([undefined, 1, 30_000]),
  measured: choose([false, true]),
  vendored: choose([false, true]),
};

tests(declarations, {
  "no-subrequest-limit": property(inputs, (options) =>
    Effect.sync(() => {
      const code = codeFor(options);
      expect(code.limits?.subRequests).toBeUndefined();
      expect(Object.keys(code.limits ?? {}).filter((limit) => limit !== "cpuMs")).toEqual([]);
    }),
  ),
  "cpu-limit-when-configured": property(inputs, (options) =>
    Effect.sync(() => {
      const code = codeFor(options);
      expect(code.limits).toEqual(
        options.cpuMs === undefined ? undefined : { cpuMs: options.cpuMs },
      );
      expect(code.globalOutbound).toBe(outbound);
      expect(code.tails).toEqual(options.measured ? [tail] : undefined);
    }),
  ),
});
