import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  acknowledgement,
  changed,
  covering,
  failed,
  gatewayWithSessionServer,
  isSetting,
  keepAlive,
  listening,
  rewritten,
  throughTheGateway,
} from "../testing/quiet-streams.ts";
import declarations from "./mcp-quiet-streams.verifies.ts";

const organizations = Array.from({ length: 1_000 }, (_, index) => `organization-${index}`);

tests(declarations, {
  "the-client-stays-while-the-session-rests": property(
    {},
    (_, { setup: { acknowledged, listens, sessionServerDies } }) =>
      Effect.gen(function* () {
        const { listener: client, sessionLetGo } = yield* listens;
        expect(sessionLetGo).toBe(true);
        const { heldDuringCall, call, listener, closes } = yield* sessionServerDies(client);
        expect(heldDuringCall).toBe(1);
        expect(call.text).toContain("was interrupted");
        expect(listener).toMatchObject({ status: 200, open: true });
        expect(listener.text.replaceAll(keepAlive, "")).toBe(rewritten(acknowledged, 1, {}));
        expect(closes).toMatchObject([
          {
            "executor.mcp.stream.phase": "gateway",
            "executor.mcp.stream.outcome": "interrupted",
          },
        ]);
      }),
    { setup: gatewayWithSessionServer, runs: 1 },
  ),
  "only-an-acknowledged-stream-stays": property(
    {
      size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 })),
      together: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
      waited: Schema.Boolean,
      breaks: Schema.Boolean,
      starts: Schema.Literals(["acknowledged", "changed", "failed", "nothing"]),
      method: Schema.Literals([listening, "tools/call"]),
      id: Schema.Union([Schema.Int, Schema.Literals(["listen:\u2028one", "höre\r\nzu", "}}\n\n"])]),
      lineEnd: Schema.Literals(["\n", "\r\n"]),
    },
    ({ size, together, waited, breaks, starts, method, id, lineEnd }) =>
      Effect.gen(function* () {
        const event = yield* acknowledgement;
        const asked = { toolsListChanged: true, resourcesListChanged: true };
        const start = {
          acknowledged: rewritten(event, id, asked).replaceAll("\n", lineEnd),
          changed,
          failed,
          nothing: "",
        }[starts];
        const parts = [waited ? keepAlive : "", start, changed];
        const { text, open, broke } = yield* throughTheGateway(
          method,
          parts,
          size,
          together,
          breaks,
        );
        const stays = method === listening && starts === "acknowledged";
        expect(open).toBe(stays);
        expect(broke).toBe(breaks && !stays);
        expect(text).toBe(stays ? rewritten(event, id, {}) : parts.join(""));
      }),
    { runs: 200 },
  ),
  "a-share-of-organizations-rests": property(
    {
      named: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      others: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      version: Schema.Literals(["", "/2.4.0", "/2.4.0 (external, cli)"]),
    },
    ({ named, others, version }) =>
      Effect.gen(function* () {
        const setting = `claude-code=${named},*=${others}`;
        expect(isSetting(setting)).toBe(true);
        const covered = (program: string, shares: string, method = listening) => {
          const covers = covering(shares);
          return organizations.filter((id) => covers(method, `${program}${version}`, id));
        };
        const near = (share: number) => [share * 10 - 60, share * 10 + 60] as const;
        for (const [program, share] of [
          ["claude-code", named],
          ["Claude-User", others],
        ] as const) {
          const chosen = covered(program, setting);
          const [least, most] = near(share);
          expect(chosen.length).toBeGreaterThanOrEqual(share === 100 ? 1_000 : least);
          expect(chosen.length).toBeLessThanOrEqual(share === 0 ? 0 : most);
          expect(covered(program, "*=100")).toEqual(organizations);
          expect(covered(program, `*=${Math.min(share + 20, 100)}`)).toEqual(
            expect.arrayContaining(chosen),
          );
          expect(covered(program, setting, "tools/call")).toEqual([]);
          expect(covered(program, "")).toEqual([]);
        }
        expect(isSetting("")).toBe(true);
        for (const wrong of [
          "all",
          "claude-code",
          "claude-code=",
          "*=101",
          "*=5,",
          "*=5;a=1",
          "*=-1",
          "*=0,*=100",
        ])
          expect(isSetting(wrong)).toBe(false);
      }),
    { runs: 30 },
  ),
  "a-huge-opening-passes": property(
    {
      uris: Schema.Int.check(Schema.isBetween({ minimum: 2_000, maximum: 4_000 })),
      size: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 200_000 })),
    },
    ({ uris, size }) =>
      Effect.gen(function* () {
        const opening = rewritten(yield* acknowledgement, 1, {
          resourceSubscriptions: Array.from({ length: uris }, (_, index) => `app://notes/${index}`),
        });
        const large = changed.repeat(2_000);
        const { text, open } = yield* throughTheGateway(listening, [opening, large], size, 1);
        const fits = opening.length <= 64 * 1024;
        expect(open).toBe(fits);
        expect(text).toBe(fits ? rewritten(opening, 1, {}) : opening + large);
      }),
    { runs: 60 },
  ),
});
