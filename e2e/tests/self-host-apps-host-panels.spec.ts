import { layer } from "@effect/vitest";
import { scenarios } from "../test-plan.ts";
import { panelsServerRenderedAndKept } from "../support/app-host-panels.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host app host panels", (it) => {
  it.effect(
    scenarios.selfHostAppsHostPanelsServerRendered.title,
    (context) => withHostedCase(context, panelsServerRenderedAndKept),
    10 * 60_000,
  );
});
