import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { sessionsKept } from "../src/infrastructure/mcp-session-store.ts";
import { approvalStore } from "../testing/approval-store.ts";
import { sessionObject } from "../testing/session-object.ts";
import declarations from "./session-window.verifies.ts";

const never = Number.POSITIVE_INFINITY;
const slowAfterwards = "await tools.notes.save({}); return await tools.notes.slow({});";

tests(declarations, {
  "closes-a-minute-after-the-last-request": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        expect((yield* object.callLasting(200)).text).toContain("slow");
        yield* object.idle(59);
        expect((yield* object.read).text).toContain("read");
        yield* object.idle(59);
        expect(yield* object.now).toMatchObject({ connected: true, pools: 1 });
        yield* object.idle(1);
        expect(yield* object.now).toMatchObject({ connected: false, pools: 1 });
      }),
    { runs: 1 },
  ),
  "waiting-program-outlives-late-alarms": property(
    {},
    () =>
      Effect.forEach([45, 180, never], (late) =>
        Effect.gen(function* () {
          const object = yield* sessionObject;
          yield* object.alarmsLateBy(late);
          const program = yield* object.ask();
          yield* object.idle(14 * 60);
          expect(yield* object.now).toMatchObject({ connected: true });
          expect((yield* object.answer(program)).text).toContain("kept and saved");
          expect(yield* object.now).toMatchObject({ activations: 1 });
        }).pipe(Effect.scoped),
      ),
    { runs: 1 },
  ),
  "busy-session-holds-with-a-new-connection": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        yield* object.alarmsLateBy(never);
        yield* object.readEvery(50, 24);
        expect(yield* object.now).toMatchObject({ pools: 1 });
        const program = yield* object.ask();
        yield* object.idle(14 * 60);
        expect((yield* object.answer(program)).text).toContain("kept and saved");
        expect(yield* object.now).toMatchObject({ activations: 1 });
      }),
    { runs: 1 },
  ),
  "lost-connection-is-opened-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        const program = yield* object.ask();
        yield* object.idle(200);
        yield* object.loseConnections;
        yield* object.idle(30);
        expect(yield* object.now).toMatchObject({ connected: true });
        yield* object.alarmsLateBy(never);
        yield* object.idle(600);
        expect((yield* object.answer(program)).text).toContain("kept and saved");
        expect(yield* object.now).toMatchObject({ activations: 1 });
      }),
    { runs: 1 },
  ),
  "window-starts-again-after-the-last-program": property(
    {},
    () =>
      Effect.forEach(
        ["answered", "denied", "cancelled", "failed", "interrupted", "expired"] as const,
        (end) =>
          Effect.gen(function* () {
            const object = yield* sessionObject;
            yield* object.alarmsLateBy(never);
            const first = yield* object.ask();
            const last = yield* object.ask(
              end === "interrupted"
                ? slowAfterwards
                : end === "failed"
                  ? 'await tools.notes.save({}); throw new Error("no notes");'
                  : undefined,
            );
            yield* object.idle(100);
            expect((yield* object.answer(first)).text).toContain("kept and saved");
            yield* object.idle(100);
            expect(yield* object.now).toMatchObject({ connected: true });
            if (end === "expired") yield* object.idle(15 * 60 - 200 + 1);
            else if (end === "interrupted") yield* object.leaveWhileAnswering(last);
            else {
              const action =
                end === "denied" ? "decline" : end === "cancelled" ? "cancel" : "accept";
              const { text } = yield* object.answer(last, action);
              expect(text).toContain(
                {
                  answered: "kept and saved",
                  denied: "ApprovalDenied",
                  cancelled: "ApprovalCancelled",
                  failed: "no notes",
                }[end],
              );
            }
            yield* object.idle(57);
            expect(yield* object.now).toMatchObject({ connected: true, activations: 1 });
            yield* object.idle(4);
            expect(yield* object.now).toMatchObject({ connected: false });
          }).pipe(Effect.scoped),
      ),
    { runs: 1 },
  ),
  "waiting-program-is-held-by-its-alarm": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        const program = yield* object.ask();
        yield* object.databaseRefuses(true);
        yield* object.idle(600);
        expect(yield* object.now).toMatchObject({ connected: false });
        yield* object.databaseRefuses(false);
        expect((yield* object.answer(program)).text).toContain("kept and saved");
        expect(yield* object.now).toMatchObject({ activations: 1 });
        yield* object.idle(100);
        expect(yield* object.now).toMatchObject({ inMemory: false });

        const next = yield* object.ask();
        yield* object.databaseRefuses(true);
        yield* object.idle(65);
        expect(yield* object.now).toMatchObject({ connected: false });
        yield* object.databaseRefuses(false);
        yield* object.idle(30);
        expect(yield* object.now).toMatchObject({ connected: true });
        yield* object.alarmsLateBy(never);
        yield* object.idle(600);
        expect((yield* object.answer(next)).text).toContain("kept and saved");
        expect(yield* object.now).toMatchObject({ activations: 2 });
      }),
    { runs: 1 },
  ),
  "session-continues-after-eviction": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        yield* object.idle(59);
        expect(yield* object.now).toMatchObject({ inMemory: true });
        yield* object.idle(1);
        expect(yield* object.now).toMatchObject({ inMemory: false, activations: 1 });
        const answered = yield* object.read;
        expect(answered.status).toBe(200);
        expect(answered.text).toContain("read");
        expect(yield* object.now).toMatchObject({ activations: 2 });
        expect((yield* object.answer(yield* object.ask())).text).toContain("kept and saved");
        yield* object.idle(59);
        expect(yield* object.now).toMatchObject({ inMemory: true });
        yield* object.idle(1);
        expect(yield* object.now).toMatchObject({ inMemory: false, activations: 2 });
      }),
    { runs: 1 },
  ),
  "ended-approvals-outlive-eviction": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        const first = yield* object.ask();
        yield* object.idle(1);
        const decline = Effect.flatMap(
          object.ask("await Promise.all(Array.from({ length: 100 }, () => tools.notes.save({})));"),
          (one) => object.answer(one, "decline"),
        );
        yield* Effect.replicateEffect(decline, 44);
        yield* object.idle(15 * 60);
        yield* Effect.replicateEffect(decline, 3);
        yield* object.idle(65);
        expect(yield* object.now).toMatchObject({ inMemory: false, activations: 1 });
        expect((yield* object.answer(first)).text).toContain("expired");
        expect(yield* object.now).toMatchObject({ activations: 2 });
      }),
    { runs: 1 },
  ),
  "ends-are-forgotten-in-order": property(
    {
      together: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 })),
      pause: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
      earlier: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
    },
    ({ together, pause, earlier }) =>
      Effect.sync(() => {
        const store = approvalStore();
        for (let index = 0; index < earlier; index += 1)
          store.answeredByAnEarlierVersion(`earlier-${index}`);
        store.issue("open");
        const ids = Array.from({ length: 4_999 }, (_, index) => `${(index * 7_919) % 4_999}`);
        for (let from = 0; from < ids.length; from += together) {
          const batch = ids.slice(from, from + together);
          for (const id of batch) store.issue(id);
          for (const id of batch) store.answer(id);
          store.pass(pause);
        }
        for (let index = 0; index < 256; index += 1) store.issue(`later-${index}`);
        expect(ids.filter((id) => store.read(id) !== undefined)).toEqual(ids.slice(-4_096));
        expect(store.read("open")).toMatchObject({ caller: "ada" });
      }),
    { runs: 20 },
  ),
  "session-in-use-outlives-opened-sessions": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        yield* object.idle(20);
        expect((yield* object.read).status).toBe(200);
        yield* object.openSessions(5_000);
        expect(yield* object.storedSessions).toBeLessThanOrEqual(
          sessionsKept.opened + sessionsKept.usedAgain + sessionsKept.prunedAfter,
        );
        yield* object.restart;
        expect((yield* object.read).status).toBe(200);
        expect(yield* object.now).toMatchObject({ activations: 2 });
      }),
    { runs: 1 },
  ),
  "session-in-use-outlives-a-log-level-change": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        yield* object.idle(20);
        expect((yield* object.read).status).toBe(200);
        expect((yield* object.setLogLevel).status).toBe(200);
        yield* object.openSessions(3_000);
        yield* object.restart;
        expect((yield* object.read).status).toBe(200);
        expect(yield* object.now).toMatchObject({ activations: 2 });
      }),
    { runs: 1 },
  ),
  "session-with-a-running-call-outlives-a-restart": property(
    {},
    () =>
      Effect.gen(function* () {
        const object = yield* sessionObject;
        yield* object.restartDuringCall(object.openSessions(3_000));
        yield* object.openSession;
        expect((yield* object.read).status).toBe(200);
        expect(yield* object.now).toMatchObject({ activations: 2 });
      }),
    { runs: 1 },
  ),
});
