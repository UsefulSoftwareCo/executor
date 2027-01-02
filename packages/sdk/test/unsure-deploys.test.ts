import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema, SchemaAST } from "effect";
import { AppHostUnavailable } from "../src/contracts/apps.ts";
import { VersionBuildFailed } from "../src/contracts/version.ts";
import declarations from "./unsure-deploys.verifies.ts";

const once = { runs: 1 };

tests(declarations, {
  "an-unfinished-deploy-is-checked-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const error = new AppHostUnavailable({ reason: "The app host did not answer." });
        const wire = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(AppHostUnavailable))(
          error,
        );
        expect(wire).toMatchObject({
          recovery: { action: "Check what this deploy did before you deploy again." },
        });
        expect(error.retryable).toBe(false);
        const said = JSON.stringify([wire, error.description, error.recovery]);
        expect(said).toContain("the new version may be live");
        expect(said).not.toMatch(/did not finish this deploy|app host .*did not answer, or/iu);
        expect(said).not.toMatch(/try the deploy again|repeat the same deploy|not activated/iu);
      }),
    once,
  ),
  "a-failed-build-does-not-promise-no-change": property(
    {},
    () =>
      Effect.sync(() => {
        const described = SchemaAST.resolveAt<string>("description")(VersionBuildFailed.ast);
        expect(described).toContain(
          "or made the new version live: check the app before you deploy again",
        );
        expect(described).not.toMatch(
          /no new app was created|version is unchanged|has no app id/iu,
        );
      }),
    once,
  ),
});
