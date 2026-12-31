import { Effect } from "effect";
import { channelOf } from "../contracts/release-channels.ts";
import type { PublishStep } from "../contracts/release-rules.ts";

const claimsItself: ReadonlyArray<PublishStep> = ["preflight", "export", "draft"];
const makesNothingPublic: ReadonlyArray<PublishStep> = ["docs"];

export const lostHold = <E, R>(request: {
  readonly version: string;
  readonly step: PublishStep;
  readonly held: Effect.Effect<boolean, E, R>;
  readonly reached: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const { version, step, held, reached } = request;
    if (channelOf(version) !== "latest") return undefined;
    if (claimsItself.includes(step) || makesNothingPublic.includes(step)) return undefined;
    if (yield* held) return undefined;
    return `this run no longer holds the publication of ${version}, so it stopped before ${step}. This run found or put at ${version}: ${reached.join(", ") || "nothing"}. It changed no other name; compare the rest by hand (RELEASING.md)`;
  });
