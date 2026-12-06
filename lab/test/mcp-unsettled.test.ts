import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { withUnsettled } from "../src/implementation/agent.ts";
import declarations from "./mcp-unsettled.verifies.ts";

const key = Schema.Literals(["repository", "name", "id", "value"]);
const leaf = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
const record = Schema.Record(key, leaf);
const nested = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.Array(Schema.Struct({ path: Schema.String, value: record })),
});

const fields = (value: unknown, field: string): Array<unknown> =>
  Array.isArray(value)
    ? value.flatMap((item) => fields(item, field))
    : typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([name, item]) =>
          name === field ? [item] : fields(item, field),
        )
      : [];

const without = (value: unknown, field: string): unknown =>
  Array.isArray(value)
    ? value.map((item) => without(item, field))
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([name]) => name !== field)
            .map(([name, item]) => [name, without(item, field)]),
        )
      : value;

tests(declarations, {
  "shows-late-fields-unsettled": property({ result: nested }, ({ result }) =>
    Effect.sync(() => {
      const shown = withUnsettled(result, "repository");
      for (const value of fields(shown, "repository")) expect(value).toBe("<unsettled>");
      expect(fields(shown, "repository").length).toBe(fields(result, "repository").length);
      expect(without(shown, "repository")).toEqual(without(result, "repository"));
    }),
  ),
});
