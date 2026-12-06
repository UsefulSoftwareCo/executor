import { Effect, Path } from "effect";
import { noCheck, type Recipe } from "../recipe.ts";
import { productId } from "../targets.ts";

export const launcherStub = productId("launcher-stub");

export const launcherStubRecipe: Recipe = {
  id: launcherStub,
  target: "darwin-universal",
  versioned: false,
  needsSigning: false,
  buildsOn: ["darwin"],
  sources: ["apps/local/desktop/assets/launcher-stub.c", "ci/src/implementation/recipes/stub.ts"],
  needs: [],
  values: { minimum: "11.0", architectures: "arm64 x86_64" },
  outputs: () => [{ path: "launcher-stub", role: "intermediate", kind: "file" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      yield* context.run("clang", [
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=11.0",
        "-Os",
        "-Wall",
        "-Werror",
        "-framework",
        "CoreFoundation",
        "-o",
        path.join(context.out, "launcher-stub"),
        path.join(context.root, "apps/local/desktop/assets/launcher-stub.c"),
      ]);
    }),
  check: noCheck,
};
