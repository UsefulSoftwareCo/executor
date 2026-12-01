import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { pageBuildSandbox, sandboxedPageBuildWait } from "../support/page-build-kernel.ts";
import { selfHostPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";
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
  id: Schema.String,
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
const Refused = Schema.Struct({ stage: Schema.String, message: Schema.String });

const examplePage = Effect.map(readAppDirectory("packages/apps-next/example"), withViteBuild);

const stepLimitMs = 180_000;
const answerMarginMs = 60_000;
const promptMs = 15_000;

type Files = ReadonlyArray<{ readonly path: string; readonly content: string }>;

const hangsAndRecovers = (
  name: string,
  stage: "build" | "install",
  shape: (files: Files, marker: string) => Files,
) =>
  Effect.gen(function* () {
    const sandbox = yield* pageBuildSandbox;
    if (!sandbox.builds) return yield* selfHostPageRefusedBelowLandlock4(sandbox.abi ?? -1);
    const { api, actors, prefix } = yield* selfHostAppsHostSetup;
    const evidence = yield* Evidence;
    const page = yield* examplePage;
    const first = yield* api.request(
      actors.owner,
      "POST",
      `${prefix}/apps/deploy`,
      { name, files: page },
      {},
      sandboxedPageBuildWait,
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const existing = (yield* body(Deployed, first)).id;
    const marker = hangMarker();
    const unitsBefore = yield* pageUnits;
    const hanging = yield* timed(
      api.request(
        actors.owner,
        "POST",
        `${prefix}/apps/${existing}/deploy`,
        { files: shape(page, marker) },
        {},
        sandboxedPageBuildWait,
      ),
    );
    yield* evidence.json("hanging-deploy.json", {
      ms: hanging.ms,
      status: hanging.value.status,
      body: hanging.value.body,
    });
    expect(
      hanging.ms,
      `the deploy answers within the ${stage} limit, not after the caller gives up`,
    ).toBeLessThan(stepLimitMs + answerMarginMs);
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
      api.request(
        actors.owner,
        "DELETE",
        `${prefix}/apps/${existing}`,
        undefined,
        {},
        "60 seconds",
      ),
    );
    yield* evidence.json("removed.json", { ms: removed.ms, status: removed.value.status });
    expect(removed.value.status, JSON.stringify(removed.value.body)).toBe(200);
    expect(removed.ms, "removing the app whose redeploy was stopped answers promptly").toBeLessThan(
      promptMs,
    );
    const good = yield* timed(
      api.request(
        actors.owner,
        "POST",
        `${prefix}/apps/deploy`,
        { name: `${name}, then a good page`, files: page },
        {},
        sandboxedPageBuildWait,
      ),
    );
    yield* evidence.json("good-deploy.json", { ms: good.ms, status: good.value.status });
    expect(good.value.status, JSON.stringify(good.value.body)).toBe(200);
    const built = yield* body(Deployed, good.value);
    yield* Effect.addFinalizer(() =>
      api.request(actors.owner, "DELETE", `${prefix}/apps/${built.id}`).pipe(Effect.ignore),
    );
    expect(built.warnings, "the next page builds").toBeUndefined();
  }).pipe(Effect.provide(McpClient.layer));

const hangingBuild = (kind: HangingBuild) => (files: Files, marker: string) =>
  files.map((file) =>
    file.path === "ui/vite.config.ts"
      ? { ...file, content: hangingViteConfig(kind, marker) }
      : file,
  );

layer(HostedLive, { excludeTestServices: true })("Self-host page build that hangs", (it) => {
  it.effect(
    scenarios.selfHostAppsPageBuildHangHoldsOutput.title,
    (context) =>
      withHostedCase(
        context,
        hangsAndRecovers("Page whose build never ends", "build", hangingBuild("holds-output")),
      ),
    { timeout: 14 * 60_000 },
  );
  it.effect(
    scenarios.selfHostAppsPageBuildHangIgnoresStop.title,
    (context) =>
      withHostedCase(
        context,
        hangsAndRecovers("Page whose build ignores stop", "build", hangingBuild("ignores-stop")),
      ),
    { timeout: 14 * 60_000 },
  );
  it.effect(
    scenarios.selfHostAppsPageInstallHang.title,
    (context) =>
      withHostedCase(
        context,
        hangsAndRecovers("Page whose install never ends", "install", (files) =>
          withStalledInstall(files),
        ),
      ),
    { timeout: 14 * 60_000 },
  );
});
