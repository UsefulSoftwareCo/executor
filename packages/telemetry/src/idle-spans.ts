import type { OtlpTracer } from "effect/observability";

type ResourceSpans = OtlpTracer.TraceData["resourceSpans"][number];
type ExportedSpan = ResourceSpans["scopeSpans"][number]["spans"][number];

export const idleSpanNames: ReadonlySet<string> = new Set([
  "apply.resource",
  "mcp.backend.dispatch",
  "oauth.resolve",
  "oauth.usable",
  "plan.diff.actionDeletion",
  "plan.diff.deletion",
  "plan.diff.resource",
  "runtime.app.rpc.release",
  "runtime.app.rpc.start",
  "runtime.cloud.database.initialize",
  "runtime.cloud.executor.initialize",
  "sdk.accounts.resolve",
  "sdk.credentials.decrypt",
  "sdk.invocation.snapshot",
  "sdk.tools.kind",
  "sdk.tools.listing",
  "sdk.tools.listing.kept",
  "sdk.tools.searchable",
]);

const internalKind = 1;
const errorStatus = 2;
const alwaysKept = ["effect.fiber.interrupted", "executor.runner.", "executor.supervisor."];

const idle = (span: ExportedSpan) =>
  idleSpanNames.has(span.name) &&
  span.startTimeUnixNano === span.endTimeUnixNano &&
  span.kind === internalKind &&
  span.status.code !== errorStatus &&
  span.events.length === 0 &&
  span.links.length === 0 &&
  !span.attributes.some(({ key }) => alwaysKept.some((prefix) => key.startsWith(prefix)));

export const withoutIdleSpans = (batch: ReadonlyArray<ResourceSpans>): Array<ResourceSpans> => {
  const parents = new Map<string, string | undefined>();
  const id = (span: ExportedSpan, spanId = span.spanId) => `${span.traceId}:${spanId}`;
  for (const resource of batch)
    for (const scope of resource.scopeSpans)
      for (const span of scope.spans) if (idle(span)) parents.set(id(span), span.parentSpanId);
  if (parents.size === 0) return [...batch];
  const attached = (span: ExportedSpan): ExportedSpan => {
    let parentSpanId = span.parentSpanId;
    while (parentSpanId !== undefined && parents.has(id(span, parentSpanId)))
      parentSpanId = parents.get(id(span, parentSpanId));
    return parentSpanId === span.parentSpanId ? span : { ...span, parentSpanId };
  };
  return batch.flatMap((resource) => {
    const scopeSpans = resource.scopeSpans.flatMap((scope) => {
      const spans = scope.spans.filter((span) => !parents.has(id(span))).map(attached);
      return spans.length === 0 ? [] : [{ ...scope, spans }];
    });
    return scopeSpans.length === 0 ? [] : [{ ...resource, scopeSpans }];
  });
};
