import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { ConfigProvider, Effect, Exit } from "effect";
import { keepsDeleted } from "../src/contracts/organization-hold.ts";
import declarations from "./organization-hold-setting.verifies.ts";

const one = "organization-one";
const two = "organization-two";

const kept = (setting: string | undefined) =>
  keepsDeleted.pipe(
    Effect.map((keeps) => [one, two].map((id) => keeps(OrganizationId.make(id)))),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({
        env: setting === undefined ? {} : { EXECUTOR_ORGANIZATION_HOLD: setting },
      }),
    ),
  );

tests(declarations, {
  "only-the-chosen-organizations": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* kept(undefined)).toEqual([false, false]);
        expect(yield* kept("off")).toEqual([false, false]);
        expect(yield* kept(one)).toEqual([true, false]);
        expect(yield* kept(`${one},${two}`)).toEqual([true, true]);
        expect(yield* kept("on")).toEqual([true, true]);
        for (const setting of ["true", "On", `${one}, ${two}`, `${one},`, "all "])
          expect(Exit.isFailure(yield* Effect.exit(kept(setting))), setting).toBe(true);
      }),
    { runs: 1 },
  ),
});
