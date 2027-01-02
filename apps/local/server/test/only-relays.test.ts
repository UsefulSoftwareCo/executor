import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { onlyRelays } from "../src/implementation/only-relays.ts";
import declarations from "./only-relays.verifies.ts";

const host = "https://executor.example.com";
const relays = [
  [],
  ["--host", host],
  [`--host=${host}`],
  ["--profile", "work"],
  ["--profile=work", "--host", host],
  ["--header-env", "CF-Access-Client-Id=CF_ACCESS_CLIENT_ID"],
  ["--header-env=X-One=ONE", "--header-env", "X-Two=TWO", "--host", host],
];
const others = [
  ["--help"],
  ["-h"],
  ["--version"],
  ["--completions", "bash"],
  ["--completions=bash"],
  ["--log-level", "debug"],
  ["--hots", host],
  ["--host"],
  ["--host", "--help"],
  ["--host", host, "--help"],
  ["--host", host, "extra"],
  ["extra"],
  ["--"],
];
const index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }));

tests(declarations, {
  "only-a-plain-relay-skips-the-whole-cli": property(
    { relay: index, other: index },
    ({ relay, other }) =>
      Effect.sync(() => {
        for (const flags of relays)
          expect(onlyRelays(["mcp", ...flags]), flags.join(" ")).toBe(true);
        for (const flags of others)
          expect(onlyRelays(["mcp", ...flags]), flags.join(" ")).toBe(false);
        const plain = relays[relay % relays.length]!;
        const ambiguous = others[other % others.length]!;
        expect(onlyRelays(["mcp", ...plain, ...ambiguous])).toBe(false);
        expect(onlyRelays([...ambiguous, "mcp", ...plain])).toBe(false);
        for (const command of [[], ["search"], ["serve"], ["--log-level=debug", "mcp"]])
          expect(onlyRelays([...command, ...plain])).toBe(false);
      }),
  ),
});
