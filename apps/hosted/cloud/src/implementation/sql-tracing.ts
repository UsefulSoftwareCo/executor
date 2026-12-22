import { Context, Effect, Layer } from "effect";
import * as Statement from "effect/sql/Statement";

export const planReuseShare = 0.1;

export class PlanReuse extends Context.Reference<boolean>("executor/cloud/PlanReuse", {
  defaultValue: () => Math.random() < planReuseShare,
}) {}

export const sqlTracing = Layer.mergeAll(
  Layer.succeed(Statement.SpanPropagationEnabled, true),
  Layer.succeed(Statement.CurrentTransformer, (statement, sql, fiber, span) => {
    if (Context.get(fiber.context, PlanReuse)) {
      span.attribute("db.query.plan_reuse", true);
      return Effect.succeed(statement);
    }
    if (
      !span.sampled ||
      !/^[0-9a-f]{32}$/.test(span.traceId) ||
      !/^[0-9a-f]{16}$/.test(span.spanId)
    ) {
      return Effect.succeed(statement);
    }
    const comment = `\n/*traceparent='00-${span.traceId}-${span.spanId}-01'*/`;
    return Effect.succeed(sql`${statement}${sql.literal(comment)}`);
  }),
);
