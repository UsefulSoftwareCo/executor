import { expect } from "@effect/vitest";
import { property, standInOp, standInOpState, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  readsAfterAnOlderRead,
  readsAfterARefusal,
  readsWhileAValueIsRefused,
} from "../testing/one-password-reads.ts";
import declarations from "./one-password-reads.verifies.ts";

const notebook = {
  connection: "account:USERACME00000000000000WORK",
  reference: "op://vaultwork00000000000000000/itemnotebook00000000000000/credential",
};

tests(declarations, {
  "a-refused-value-is-not-served-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp(standInOpState({ key: "earlier-key", other: "other-key" }));
        const answers = yield* readsAfterARefusal({
          ...notebook,
          opPath: op.path,
          decline: op.change((state) => ({ ...state, app: "declines" })),
        });
        expect(answers).toEqual({
          first: "earlier-key",
          refused: { failed: "declined" },
          next: { failed: "declined" },
        });
      }),
    { runs: 1 },
  ),
  "an-older-read-brings-no-refused-value-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp({
          ...standInOpState({ key: "earlier-key", other: "other-key" }),
          app: "asks",
        });
        const answers = yield* readsAfterAnOlderRead({
          ...notebook,
          opPath: op.path,
          asked: op.asked,
          approveOnlyTheOpenQuestion: op.change((state) => ({
            ...state,
            app: "approves-only-the-open-question",
          })),
          refused: "earlier-key",
        });
        expect(answers).toEqual({
          running: "earlier-key",
          refused: { failed: "declined" },
          next: { failed: "declined" },
        });
      }),
    { runs: 1 },
  ),
  "every-waiting-call-is-answered": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp({
          ...standInOpState({ key: "current-key", other: "other-key" }),
          app: "asks",
        });
        const answers = yield* readsWhileAValueIsRefused({
          opPath: op.path,
          asked: op.asked,
          approve: op.change((state) => ({ ...state, app: "unlocked" })),
          ...notebook,
          another: "op://vaultwork00000000000000000/itembank000000000000000000/password",
          refused: "earlier-key",
        });
        expect(answers).toEqual({
          running: "current-key",
          refused: "current-key",
          joined: "current-key",
          last: "other-key",
        });
      }),
    { runs: 1 },
  ),
});
