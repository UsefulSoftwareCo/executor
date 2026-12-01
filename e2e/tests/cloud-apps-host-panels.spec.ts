import { layer } from "@effect/vitest";
import { scenarios } from "../test-plan.ts";
import { panelsServerRenderedAndKept } from "../support/app-host-panels.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud app host panels", (it) => {
  it.effect(
    scenarios.cloudAppsHostPanelsServerRendered.title,
    (context) => withHostedCase(context, panelsServerRenderedAndKept),
    10 * 60_000,
  );
});
