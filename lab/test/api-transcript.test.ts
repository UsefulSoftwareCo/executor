import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { exchangeLines, recordedExchange } from "../src/implementation/api-transcript.ts";
import { makeNormaliser } from "../src/implementation/normalise.ts";
import declarations from "./api-transcript.verifies.ts";

const secretCharacter = Schema.Literals(["a", "b", "k", "Q", "Z", "0", "7", "9", "_", "-"]);
const where = Schema.Literals(["path", "header", "request", "response", "field"]);
const name = Schema.Literals(["Greeter", "Notebook", "Tally", "Welcomer", "Archive"]);
const byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

const uuid = (bytes: ReadonlyArray<number>, salt: number) => {
  const text = bytes
    .map((value) => ((value + salt) % 256).toString(16).padStart(2, "0"))
    .join("")
    .padEnd(32, "0");
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`;
};

const rotated = <A>(items: ReadonlyArray<A>, by: number) =>
  items.length === 0
    ? items
    : [...items.slice(by % items.length), ...items.slice(0, by % items.length)];

tests(declarations, {
  "hides-secrets-and-run-to-run-values": property(
    {
      secret: Schema.Array(secretCharacter).check(Schema.isBetweenLength(16, 40)),
      at: where,
      names: Schema.Array(name).check(Schema.isBetweenLength(1, 5)),
      seeds: Schema.Array(byte).check(Schema.isBetweenLength(16, 16)),
      rotation: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_400_000 })),
      managed: Schema.Boolean,
    },
    ({ secret, at, names, seeds, rotation, offset, managed }) =>
      Effect.sync(() => {
        const key = `sk_${secret.join("")}`;
        const distinct = [...new Set(names)];
        const run = (salt: number, turn: number, started: number, withManaged: boolean) => {
          const managedItem = {
            id: `app_${uuid(seeds, salt + 50)}`,
            name: "Managed",
            managed: true,
          };
          const items = rotated(
            [...distinct, ...(withManaged ? ["Managed"] : [])]
              .map((entry, index) => ({
                id: `app_${uuid(seeds, salt + index)}`,
                name: entry,
                createdAt: new Date(started + index * 1000).toISOString(),
                ...(at === "field" ? { apiKey: key } : {}),
                ...(at === "response" ? { note: `issued ${key}` } : {}),
              }))
              .map((item) => (item.name === "Managed" ? managedItem : item)),
            turn,
          );
          const exchange = {
            method: "GET",
            path: at === "path" ? `/v1/apps?key=${key}` : "/v1/apps",
            credential: { label: "the server's API key", scheme: "bearer" as const },
            headers: at === "header" ? { "x-echo": key } : {},
            requestText: at === "request" ? JSON.stringify({ token: key, keep: key }) : undefined,
            status: 200,
            responseText: JSON.stringify(items),
          };
          const shaping = {
            unorderedBy: { key: "name" },
            leftOut: [
              {
                label: "the managed app",
                because: "it arrives in the background",
                matches: (item: unknown) =>
                  typeof item === "object" &&
                  item !== null &&
                  Reflect.get(item, "managed") === true,
              },
            ],
          };
          const secrets = [{ value: key, label: "the server's API key" }];
          const normaliser = makeNormaliser({ t0: undefined });
          const lines = exchangeLines(exchange, shaping, normaliser, secrets).join("\n");
          const recorded = JSON.stringify(recordedExchange(exchange, shaping, normaliser, secrets));
          return { lines, recorded };
        };
        const first = run(0, 0, 1_700_000_000_000, managed);
        const second = run(97, rotation, 1_700_000_000_000 + offset, !managed);
        expect(first.lines).not.toContain(key);
        expect(first.recorded).not.toContain(key);
        expect(first.lines).toContain("authorization: Bearer <the server's API key>");
        expect(second.lines).toBe(first.lines);
        expect(second.recorded).toBe(first.recorded);
        const shownNames = [...first.lines.matchAll(/"name": "(\w+)"/gu)].map((match) => match[1]);
        expect(shownNames).toEqual(distinct.toSorted());
        expect(first.lines).toContain('"<left out: the managed app>"');
        expect(first.lines).not.toContain("Managed");
      }),
  ),
});
