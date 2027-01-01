import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { withCatalogFollowHost } from "../testing/catalog-follow.ts";
import declarations from "./deployed-format.verifies.ts";

tests(declarations, {
  "an-install-names-its-format": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install({ answer: "installed" });
          expect(app).toHaveProperty("format", {
            name: "v1",
            summary: "This app's format is v1 (apps 0.0.1).",
          });
          const copy = yield* host.copy(app, "Copied desk");
          expect(copy.activeVersion).not.toBeNull();
          expect(copy).not.toHaveProperty("format");
          expect(yield* host.current(app)).not.toHaveProperty("format");
        }),
      ),
    { runs: 1 },
  ),
});
