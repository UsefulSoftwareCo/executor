import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { missingWindowsRuntime } from "../src/implementation/windows-runtime.ts";
import declarations from "./windows-runtime.verifies.ts";

const onNode = 3221225781;
const onBun = 53;
const files = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"] as const;

tests(declarations, {
  "only-when-windows-says-so": property(
    {
      installed: Schema.Struct({
        "vcruntime140.dll": Schema.Boolean,
        "vcruntime140_1.dll": Schema.Boolean,
        "msvcp140.dll": Schema.Boolean,
      }),
      status: Schema.NullOr(Schema.Literals([0, 1, onNode, onBun])),
    },
    ({ installed, status }) =>
      Effect.sync(() => {
        let started = 0;
        const missing = missingWindowsRuntime({
          systemRoot: "C:\\Windows",
          exists: (file) =>
            Object.entries(installed).some(([name, is]) => is && file.endsWith(name)),
          exitStatus: () => {
            started += 1;
            return status;
          },
        });
        const complete = Object.values(installed).every((is) => is);
        expect(missing).toBe(!complete && (status === onNode || status === onBun));
        expect(started).toBe(complete ? 0 : 1);
      }),
  ),
  "also-when-bun-shortens-the-status": property(
    { gone: Schema.Literals(files), status: Schema.Literals([onNode, onBun]) },
    ({ gone, status }) =>
      Effect.sync(() => {
        const answer = (present: ReadonlyArray<string>) =>
          missingWindowsRuntime({
            systemRoot: "C:\\Windows",
            exists: (file) => present.some((name) => file.endsWith(name)),
            exitStatus: () => status,
          });
        expect(answer([])).toBe(true);
        expect(answer(files.filter((file) => file !== gone))).toBe(true);
        expect(answer(files)).toBe(false);
      }),
  ),
});
