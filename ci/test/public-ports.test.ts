import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { portsToMerge, readPorts } from "../src/contracts/public-ports.ts";
import declarations from "./public-ports.verifies.ts";

const Ports = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));
const sha = (seed: number) => String(seed).padStart(2, "0").repeat(20);

tests(declarations, {
  "recorded-head-merges": property({ earlier: Ports }, ({ earlier }) =>
    Effect.sync(() => {
      const old = Array.from({ length: earlier }, (_, index) => `12 ${sha(60 + index)}\n`).join("");
      const recorded = readPorts(`${old}12 ${sha(1)}\n9 ${sha(2)}\n`);
      const open = readPorts(`31 ${sha(3)}\n12 ${sha(1)}\n`);
      expect(portsToMerge(recorded, open)).toEqual([
        { number: 12, head: sha(1), candidates: [sha(1)] },
      ]);
    }),
  ),
  "moved-offers-only-ported-heads": property({ ports: Ports }, ({ ports }) =>
    Effect.sync(() => {
      const heads = Array.from({ length: ports }, (_, index) => sha(10 + index));
      const recorded = heads.flatMap((head) => [
        { number: 12, head },
        { number: 13, head: sha(50) },
      ]);
      expect(portsToMerge(recorded, [{ number: 12, head: sha(40) }])).toEqual([
        { number: 12, head: sha(40), candidates: heads },
      ]);
    }),
  ),
});
