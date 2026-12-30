import { expect, it } from "@effect/vitest";
import * as Source from "apps/source";
import * as Testing from "apps/testing";
import { Effect, Exit, Layer } from "effect";

const root = new URL("./fixture/", import.meta.url);

it.effect(
  "under apps/testing, apps/source serves the app's own text files as the build would",
  () =>
    Effect.gen(function* () {
      yield* Testing.make(Layer.empty, { source: root });
      expect(yield* Source.read("guides/setup.md")).toBe("# Setup\n");
      expect(yield* Source.list("guides")).toEqual(["billing.md", "deep/", "setup.md"]);
      expect(yield* Source.list("")).toEqual(["fixtures/", "guides/"]);
      for (const path of [
        ".env",
        "key.pem",
        "skills/triage/SKILL.md",
        "index.ts",
        "../x",
        "/etc/passwd",
      ]) {
        const exit = yield* Effect.exit(Source.read(path));
        expect(Exit.isFailure(exit), path).toBe(true);
        expect(JSON.stringify(exit)).toContain("SourceFileNotFound");
      }
    }).pipe(Effect.scoped),
);

it.effect("without the source option apps/source serves no file", () =>
  Effect.gen(function* () {
    yield* Testing.make(Layer.empty);
    expect(yield* Source.list("")).toEqual([]);
  }).pipe(Effect.scoped),
);
