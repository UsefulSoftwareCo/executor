import {
  type JourneyResult,
  type MemoryKills,
  memoryKilledDetail,
  networkChangedDetail,
} from "../contracts/journey.ts";

type Failure = NonNullable<JourneyResult["failure"]>;

export const classifyFailure = (
  surfaced: Failure,
  detail: string,
  aborted: ReadonlyArray<string>,
  kills: MemoryKills = { count: 0, suspected: 0, places: [], lines: [] },
): { readonly failure: Failure; readonly detail: string } => {
  const causes = [
    ...(kills.count === 0 ? [] : [memoryKilledDetail(kills)]),
    ...(aborted.length === 0 ? [] : [networkChangedDetail(aborted)]),
  ];
  if (causes.length === 0 || (surfaced.kind === "environment" && kills.count === 0))
    return { failure: surfaced, detail };
  return {
    failure: { at: surfaced.at, kind: "environment" },
    detail: [
      ...causes,
      `The journey then failed (${surfaced.kind} at ${surfaced.at}), which ${kills.count === 0 ? "those aborted requests" : "that"} may have caused:`,
      detail,
    ].join("\n"),
  };
};

export type JourneyVerdict =
  | { readonly status: "passed" }
  | { readonly status: "failed"; readonly failure: Failure; readonly detail: string };

export const journeyVerdict = (
  outcome:
    | { readonly passed: true }
    | { readonly passed: false; readonly surfaced: Failure; readonly detail: string },
  aborted: ReadonlyArray<string>,
  kills: MemoryKills,
): JourneyVerdict => {
  if (!outcome.passed)
    return {
      status: "failed",
      ...classifyFailure(outcome.surfaced, outcome.detail, aborted, kills),
    };
  if (kills.count === 0) return { status: "passed" };
  return {
    status: "failed",
    failure: { at: "end", kind: "environment" },
    detail: [
      memoryKilledDetail(kills),
      "Every step of this journey passed, which says nothing about the product either: what was killed may have been this journey's own.",
    ].join("\n"),
  };
};
