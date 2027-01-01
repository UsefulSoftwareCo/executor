import { afterEach, expect, it } from "@effect/vitest";
import { Cause, Effect, ErrorReporter } from "effect";
import {
  callerMayRead,
  CurrentDefectSlot,
  type DefectSlot,
  encode,
  REASON_META,
  reporter,
  withReason,
} from "../../src/internal/defects.ts";
import { recordedError } from "../../src/internal/records.ts";
import { forget, redact, remember } from "../../src/internal/secrets.ts";
import { makeTelemetry } from "../../src/internal/telemetry.ts";

const owner = { kind: "app" } as const;
const token = "tok-9f3k2q7z";

afterEach(() => forget("work", owner));

const tagged = (text: string) => Object.assign(new Error("tagged failure"), { _tag: text });
const named = (text: string) => Object.assign(new Error("named failure"), { name: text });

it("a run error's _tag and Error.name read <redacted> where they held a credential", () => {
  remember("work", owner, [token]);
  const fromTag = recordedError(tagged(`Leaked ${token}`));
  const fromName = recordedError(named(`Leaked ${token}`));
  expect(JSON.stringify([fromTag, fromName])).not.toContain(token);
  expect([fromTag.tag, fromName.tag]).toEqual(["Leaked <redacted>", "Leaked <redacted>"]);
});

it.effect(
  "a failed span's error.type and its name read <redacted> where they held a credential",
  () =>
    Effect.gen(function* () {
      remember("work", owner, [token]);
      const telemetry = makeTelemetry();
      const fail = (error: Error) =>
        Effect.fail(error).pipe(
          Effect.withSpan(`span of ${token}`),
          Effect.ignore,
          Effect.provide(telemetry.layer),
        );
      yield* fail(tagged(`Leaked ${token}`));
      yield* fail(named(`Leaked ${token}`));
      const batch = telemetry.take();
      expect(JSON.stringify(batch)).not.toContain(token);
      expect(batch?.spans.map((span) => [span.name, span.attributes["error.type"]])).toEqual([
        ["span of <redacted>", "Leaked <redacted>"],
        ["span of <redacted>", "Leaked <redacted>"],
      ]);
    }),
);

it.effect("a tool defect's name and place read <redacted> where they held a credential", () =>
  Effect.gen(function* () {
    remember("work", owner, [token]);
    const report = (error: Error) =>
      Effect.gen(function* () {
        const slot: DefectSlot = { first: undefined };
        yield* Effect.withFiber((fiber) => {
          reporter.report({ cause: Cause.die(error), fiber, timestamp: 0n });
          return Effect.void;
        }).pipe(Effect.provideService(CurrentDefectSlot, slot));
        return slot.first;
      });
    const placed = named(`Leaked ${token}`);
    placed.stack = `Leaked ${token}: named failure\n    at run (/app/${token}/index.ts:3:7)`;
    const fromTag = yield* report(tagged(`Leaked ${token}`));
    const fromName = yield* report(placed);
    expect(fromTag?.name).toBe("Leaked <redacted>");
    expect(fromName).toMatchObject({
      name: "Leaked <redacted>",
      place: "/app/<redacted>/index.ts:3:7",
    });
    expect(atob(encode(fromName!).replaceAll("-", "+").replaceAll("_", "/"))).not.toContain(token);
  }),
);

it.effect(
  "only an error marked for the caller puts its message beside a tool's generic answer",
  () =>
    Effect.gen(function* () {
      remember("work", owner, [token]);
      const text = "Tool execution failed due to an internal server error.";
      const answered = (error: Error) =>
        Effect.gen(function* () {
          const slot: DefectSlot = { first: undefined };
          yield* Effect.withFiber((fiber) => {
            reporter.report({ cause: Cause.die(error), fiber, timestamp: 0n });
            return Effect.void;
          }).pipe(Effect.provideService(CurrentDefectSlot, slot));
          const reply = {
            jsonrpc: "2.0",
            id: 1,
            result: { isError: true, content: [{ type: "text", text }] },
          };
          const response = yield* Effect.promise(() =>
            withReason(
              new Request("https://app.example/mcp", {
                headers: {
                  "mcp-method": "tools/call",
                  "x-executor-call": JSON.stringify({ invocation: "this call" }),
                },
              }),
              Response.json(reply),
              undefined,
              slot,
            ),
          );
          const { result } = (yield* Effect.promise(() => response.json())) as typeof reply & {
            readonly result: { readonly _meta?: unknown };
          };
          expect(result.content).toEqual([{ type: "text", text }]);
          return result._meta;
        });
      expect(yield* answered(callerMayRead(new Error(`${token}.example is not declared`)))).toEqual(
        {
          [REASON_META]: {
            invocation: "this call",
            message: "<redacted>.example is not declared",
          },
        },
      );
      expect(yield* answered(new Error("a private detail"))).toBeUndefined();
      const copied = Object.defineProperty(
        new Error("a private detail"),
        ErrorReporter.attributes,
        {
          value: { "apps/callerMayRead": true },
        },
      );
      expect(yield* answered(copied)).toBeUndefined();
    }),
);

it("a credential of four to seven characters is redacted, and one of three is not", () => {
  remember("work", owner, ["k7Q2x9z", "a1b2", "xyz"]);
  expect(redact("keys k7Q2x9z and a1b2 and xyz")).toBe("keys <redacted> and <redacted> and xyz");
});

it.live("a held value that turns up in a span's ids or times leaves them as they were", () =>
  Effect.gen(function* () {
    const digits = (BigInt(Date.now()) * 1_000_000n).toString().slice(0, 4);
    remember("work", owner, [digits]);
    const telemetry = makeTelemetry();
    yield* Effect.logInfo(`a line about ${digits}`).pipe(
      Effect.withSpan("plain span"),
      Effect.provide(telemetry.layer),
    );
    const batch = telemetry.take();
    const span = batch?.spans[0];
    const log = batch?.logs[0];
    expect(span?.startTime.startsWith(digits), "the held value is in the span's start time").toBe(
      true,
    );
    expect(BigInt(span?.startTime ?? "x") > 0n && BigInt(span?.endTime ?? "x") > 0n).toBe(true);
    expect(span?.traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(span?.spanId).toMatch(/^[0-9a-f]{16}$/u);
    expect(log?.traceId).toBe(span?.traceId);
    expect(log?.spanId).toBe(span?.spanId);
    expect(log?.message).toEqual(["a line about <redacted>"]);
  }),
);
