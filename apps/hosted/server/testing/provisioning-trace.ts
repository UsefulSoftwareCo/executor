import { Effect, Logger, Tracer } from "effect";
import {
  ProvisioningFailed,
  type ProvisioningServices,
} from "../src/implementation/provisioning.ts";

export const services = (
  billing: Effect.Effect<void, ProvisioningFailed>,
): ProvisioningServices => ({
  requireVerifiedEmail: true,
  user: () => Effect.void,
  billing: () => billing,
  domain: Effect.void,
});

export const provisionSpans = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        if (options.name === "hosted.provision") spans.push(span);
        return span;
      },
    });
    return Effect.map(Effect.withTracer(work, tracer), (value) => ({
      value,
      spans: spans.map(({ attributes, status }) => ({
        failed: status._tag === "Ended" && status.exit._tag === "Failure",
        waiting: attributes.get("executor.provisioning.waiting"),
        failure: attributes.get("executor.provisioning.failure"),
      })),
    }));
  });

export const warningsDuring = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    return Effect.map(Effect.provide(work, Logger.layer([logger])), (value) => ({
      value,
      warnings,
    }));
  });
