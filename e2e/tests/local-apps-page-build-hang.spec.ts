import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  localPageBuildWarnings,
  pageBuildSandbox,
  sandboxedPageBuildWait,
} from "../support/page-build-kernel.ts";
import { localPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";
import {
  expectNothingLeft,
  hangMarker,
  hangingViteConfig,
  pageUnits,
  timed,
  withStalledInstall,
  type HangingBuild,
} from "../support/page-build-hang.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
const Refused = Schema.Struct({ stage: Schema.String, message: Schema.String });

const examplePage = Effect.map(readAppDirectory("packages/apps-next/example"), withViteBuild);

const buildLimitMs = 45_000;
const installLimitMs = 180_000;
const answerMarginMs = 60_000;
const promptMs = 15_000;

const hangsAndRecovers = (
  name: string,
  stage: "build" | "install",
  shape: (
    files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
    marker: string,
  ) => ReadonlyArray<{ readonly path: string; readonly content: string }>,
) =>
  Effect.gen(function* () {
    const sandbox = yield* pageBuildSandbox;
    if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
    const api = yield* Api,
      target = yield* Target,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const page = yield* examplePage;
    const first = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      { owner: "local", name, files: page },
      headers,
      sandboxedPageBuildWait,
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const existing = (yield* body(Deployed, first)).app.id;
    const marker = hangMarker();
    const unitsBefore = yield* pageUnits;
    const hanging = yield* timed(
      session.send(
        "POST",
        "/v1/apps/deploy",
        { owner: "local", app: existing, files: shape(page, marker) },
        headers,
        sandboxedPageBuildWait,
      ),
    );
    yield* evidence.json("hanging-deploy.json", {
      ms: hanging.ms,
      status: hanging.value.status,
      body: hanging.value.body,
    });
    const limitMs = stage === "build" ? buildLimitMs : installLimitMs;
    expect(
      hanging.ms,
      `the deploy answers within the ${stage} limit, not after the caller gives up`,
    ).toBeLessThan(limitMs + answerMarginMs);
    expect(hanging.value.status, JSON.stringify(hanging.value.body)).toBe(422);
    const refused = yield* body(Refused, hanging.value);
    expect(refused.stage, "the app build's own stage for the page's step").toBe(
      stage === "build" ? "compile" : "dependencies",
    );
    expect(refused.message, "the product's own refusal for a step past its limit").toContain(
      `The page's ${stage} took longer than`,
    );
    yield* evidence.json("left.json", yield* expectNothingLeft(marker, unitsBefore));
    const removed = yield* timed(
      session.send("DELETE", `/v1/apps/${existing}`, undefined, headers, "60 seconds"),
    );
    yield* evidence.json("removed.json", { ms: removed.ms, status: removed.value.status });
    expect(removed.value.status, JSON.stringify(removed.value.body)).toBe(200);
    expect(removed.ms, "removing the app whose redeploy was stopped answers promptly").toBeLessThan(
      promptMs,
    );
    const good = yield* timed(
      session.send(
        "POST",
        "/v1/apps/deploy",
        { owner: "local", name: `${name}, then a good page`, files: page },
        headers,
        sandboxedPageBuildWait,
      ),
    );
    yield* evidence.json("good-deploy.json", { ms: good.ms, status: good.value.status });
    expect(good.value.status, JSON.stringify(good.value.body)).toBe(200);
    const built = yield* body(Deployed, good.value);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${built.app.id}`, undefined, headers).pipe(Effect.ignore),
    );
    expect(built.warnings, "the next page builds").toEqual(yield* localPageBuildWarnings);
  });

const hangingBuild =
  (kind: HangingBuild) =>
  (files: ReadonlyArray<{ readonly path: string; readonly content: string }>, marker: string) =>
    files.map((file) =>
      file.path === "ui/vite.config.ts"
        ? { ...file, content: hangingViteConfig(kind, marker) }
        : file,
    );

layer(TestLive, { excludeTestServices: true })("Local page build that hangs", (it) => {
  it.effect(
    scenarios.localAppsPageBuildHangHoldsOutput.title,
    (context) =>
      withCase(
        context,
        hangsAndRecovers("Page whose build never ends", "build", hangingBuild("holds-output")),
      ),
    { timeout: 12 * 60_000 },
  );
  it.effect(
    scenarios.localAppsPageBuildHangIgnoresStop.title,
    (context) =>
      withCase(
        context,
        hangsAndRecovers("Page whose build ignores stop", "build", hangingBuild("ignores-stop")),
      ),
    { timeout: 12 * 60_000 },
  );
  it.effect(
    scenarios.localAppsPageInstallHang.title,
    (context) =>
      withCase(
        context,
        hangsAndRecovers("Page whose install never ends", "install", (files) =>
          withStalledInstall(files),
        ),
      ),
    { timeout: 14 * 60_000 },
  );
});
