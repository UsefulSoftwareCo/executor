import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { REASON_META } from "../../apps-next/src/internal/defects.ts";
import { toolErrorOf } from "../src/node/gateway.ts";
import declarations from "./stated-reason.verifies.ts";

const generic = "Tool execution failed due to an internal server error.";

tests(declarations, {
  "a-stated-reason-replaces-the-generic-text": property(
    { host: Schema.Literals(["api.example.com", "127.0.0.1:8080"]), readOnly: Schema.Boolean },
    ({ host, readOnly }) =>
      Effect.sync(() => {
        const reason = `${host} is not one of the hosts work's provider declares`;
        const answer = (meta: Readonly<Record<string, unknown>>, text = generic) =>
          toolErrorOf(
            { isError: true, content: [{ type: "text", text }], _meta: meta },
            readOnly,
            "this call",
          );
        const warning = readOnly ? {} : { mayHaveWritten: true };

        const said = { [REASON_META]: { invocation: "this call", message: reason } };
        const stated = answer(said);
        expect(stated).toMatchObject({ failure: { source: "app", message: reason }, ...warning });
        expect(stated.reason).toContain(reason);
        expect("mayHaveWritten" in stated).toBe(!readOnly);
        expect(answer({})).toMatchObject({ failure: { message: generic }, ...warning });
        for (const other of [
          reason,
          7,
          { message: reason },
          { invocation: "another call", message: reason },
        ])
          expect(answer({ [REASON_META]: other })).toMatchObject({ failure: { message: generic } });

        const declared = answer(said, "Pick a shorter name.");
        expect(declared.reason).toBe("Pick a shorter name.");
      }),
  ),
});
