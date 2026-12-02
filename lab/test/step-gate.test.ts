import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { runStep, type StepKind, type StepWait } from "../src/implementation/step-gate.ts";
import declarations from "./step-gate.verifies.ts";

const product = "http://127.0.0.1:4000";

const standIn = (url: string, settledAtStart = false) => {
  const events: Array<string> = [];
  const waits: Array<StepWait> = [];
  let settled = settledAtStart;
  let settle = () => {};
  const settling = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let begin = () => {};
  const begun = new Promise<"settle wait">((resolve) => {
    begin = () => resolve("settle wait");
  });
  let clock = 0;
  const gate = {
    page: {
      url: () => url,
      isSettled: () => Promise.resolve(settled),
      untilSettled: () => {
        events.push("settle wait");
        begin();
        return settling.then(() => {
          settled = true;
          events.push("settled");
        });
      },
      untilHydrated: () => {
        events.push("hydrated");
        return Promise.resolve();
      },
    },
    productOrigin: () => product,
    now: () => (clock += 25),
    record: (wait: StepWait) => {
      waits.push(wait);
    },
  };
  return { gate, events, waits, begun, settle: () => settle() };
};

const step = (page: ReturnType<typeof standIn>, kind: StepKind, because?: string) => {
  let acted = () => {};
  const action = new Promise<"action">((resolve) => {
    acted = () => resolve("action");
  });
  const done = runStep(
    page.gate,
    kind,
    "open Apps",
    () => {
      page.events.push("action");
      acted();
      return Promise.resolve(kind);
    },
    because,
  );
  return { action, done };
};

const where = {
  product: `${product}/apps`,
  blank: "about:blank",
  elsewhere: "http://127.0.0.1:5999/login",
};
const reason = "the app installs in the background";

tests(declarations, {
  "acts-on-a-settled-page": property(
    {
      kind: Schema.Literals(["act", "read", "actWhileLoading", "readWhileLoading"]),
      at: Schema.Literals(["product", "blank", "elsewhere"]),
      settledAtStart: Schema.Boolean,
    },
    ({ kind, at, settledAtStart }) =>
      Effect.promise(async () => {
        const page = standIn(where[at], settledAtStart);
        const loading = kind === "actWhileLoading" || kind === "readWhileLoading";
        const { action, done } = step(page, kind, loading ? reason : undefined);
        const waits = at === "product" && !loading && !settledAtStart;
        expect(await Promise.race([page.begun, action])).toBe(waits ? "settle wait" : "action");
        if (waits) {
          expect(page.events).toEqual(["settle wait"]);
          page.settle();
        }
        expect(await done).toBe(kind);
        expect(page.events).toEqual(
          waits
            ? ["settle wait", "settled", "action"]
            : loading && at === "product"
              ? ["hydrated", "action"]
              : ["action"],
        );
        expect(page.waits).toEqual(
          loading
            ? [{ step: "open Apps", whileLoading: reason }]
            : waits
              ? [{ step: "open Apps", waitedMs: 25 }]
              : [],
        );
      }),
  ),
});
