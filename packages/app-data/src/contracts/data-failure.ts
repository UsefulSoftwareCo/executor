import { Schema } from "effect";

export const PlatformFailure = Schema.Literals([
  "too-large",
  "memory",
  "cpu",
  "timeout",
  "overloaded",
  "reset",
  "disconnected",
  "hung",
  "internal",
]);
export type PlatformFailure = typeof PlatformFailure.Type;

export const DataFailure = Schema.Literals([
  ...PlatformFailure.literals,
  "turned-away",
  "cold-start",
  "stopped",
  "invalid-result",
  "invalid-invocation",
  "other-app",
  "duplicate",
  "storage",
  "socket",
  "unrecognized",
]);
export type DataFailure = typeof DataFailure.Type;

export const dataFailures: Record<DataFailure, string> = {
  "too-large": "A value crossing Workers RPC for the app's data facet exceeded its size limit",
  memory: "The app's data facet exceeded its memory limit",
  cpu: "The app's data facet exceeded its CPU time limit",
  timeout: "The app's data facet exceeded a time limit",
  overloaded: "The app's data facet was overloaded",
  reset: "The runtime reset the app's data facet",
  disconnected: "The connection to the app's data facet was lost",
  hung: "The app's data facet can never answer",
  internal: "The runtime failed internally while the app's data facet ran",
  "turned-away": "The data supervisor turned the call away before the app received it",
  "cold-start": "The app's data facet could not be loaded",
  stopped: "The data supervisor stopped the app's data facet during the call",
  "invalid-result": "The app's data facet returned a value that is not JSON",
  "invalid-invocation": "The data supervisor could not read the call",
  "other-app": "The call reached another app's data supervisor",
  duplicate: "The data supervisor already runs a call with this ID",
  storage: "The data supervisor could not read or write its own records",
  socket: "The data supervisor could not tell a subscriber about a change",
  unrecognized: "The app's data facet failed for a reason the runtime did not recognize",
};

export class SupervisorFailed extends Schema.TaggedError<SupervisorFailed>("SupervisorFailed")(
  "AppDatabaseError",
  {
    reason: Schema.Literal("storage"),
    kind: DataFailure,
    ending: Schema.optionalKey(Schema.Literal(true)),
  },
) {}
