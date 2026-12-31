import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  commandEnvironment,
  heldBackVariables,
  leftOutProxies,
  parseCommandVariables,
} from "../src/command-environment.ts";
import declarations from "./command-environment.verifies.ts";

const Word = Schema.String.check(Schema.isPattern(/^[A-Z]{3,8}$/u));

tests(declarations, {
  "only-listed-variables-pass": property(
    { platform: Schema.Literals(["linux", "darwin", "win32"]), word: Word },
    ({ platform, word }) =>
      Effect.sync(() => {
        const windows = platform === "win32";
        const spelled = (name: string) => (windows ? name.toLowerCase() : name);
        const other = `SERVICE_${word}`;
        const reserved = `EXECUTOR_${word}`;
        const host = {
          [windows ? "Path" : "PATH"]: "/bin",
          HTTPS_PROXY: "http://proxy.example",
          NODE_EXTRA_CA_CERTS: "/ca.pem",
          TERM: "() { ignored; }",
          ALL_PROXY: "http://name:word@proxy.example",
          CI: "1",
          OS: "system",
          [other]: "other",
          [spelled(reserved)]: "reserved",
          unset: undefined,
        };
        const plain = commandEnvironment({ platform, host, own: {} });
        expect(plain).toEqual({
          [windows ? "Path" : "PATH"]: "/bin",
          HTTPS_PROXY: "http://proxy.example",
          NODE_EXTRA_CA_CERTS: "/ca.pem",
        });
        const { allowed, ignored } = parseCommandVariables(
          ` ${spelled(other)}, ${reserved} ${spelled(reserved)},A=B,*`,
        );
        expect(allowed).toEqual([spelled(other)]);
        expect(ignored).toEqual([...new Set([reserved, spelled(reserved)]), "A=B", "*"]);
        expect(
          commandEnvironment({
            platform,
            host,
            own: { PATH: "/own", [reserved]: "own" },
            allowed: [...allowed, reserved, "ALL_PROXY"],
          }),
        ).toEqual({
          ...plain,
          [windows ? "Path" : "PATH"]: "/own",
          ALL_PROXY: "http://name:word@proxy.example",
          [other]: "other",
          [reserved]: "own",
        });
        const text = `Set ${spelled(other)}, ${reserved}, PATH, CI or ${other}_FILE. ${other} is missing: ci error, os error 2.`;
        expect(heldBackVariables({ platform, host, passed: Object.keys(plain), text })).toEqual([
          spelled(other),
          "CI",
        ]);
        const left = (passed: Readonly<Record<string, string>>) =>
          leftOutProxies({ platform, host, passed: Object.keys(passed) });
        expect(left(plain)).toEqual(["ALL_PROXY"]);
        expect(left({ ...plain, [spelled("ALL_PROXY")]: "own" })).toEqual([]);
      }),
    { runs: 50 },
  ),
});
