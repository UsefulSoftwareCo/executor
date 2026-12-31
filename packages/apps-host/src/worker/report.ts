import {
  type AppStatus,
  type CallReport,
  type EmittedEvent,
  EVENTS_PER_ANSWER,
  type StartFailure,
  type TelemetryBatch,
} from "../../../apps-next/src/contract.ts";

const REPORT_TEXT = 2_000;
const REPORT_ITEMS = 1_000;
const TELEMETRY_ITEMS = 20_000;
const START_FAILURE_REASONS: ReadonlySet<string> = new Set([
  "missing-setting",
  "invalid-setting",
  "start-failed",
]);
const PARKED_KINDS: ReadonlySet<string> = new Set(["workflow", "scheduled-job", "entity"]);
// external: the latest time a Date holds, in epoch milliseconds.
const LATEST_TIME = 8.64e15;

type Checked<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly problem: string };

const refused = (problem: string): Checked<never> => ({ ok: false, problem });
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= LATEST_TIME;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const clip = (text: string) => (text.length > REPORT_TEXT ? text.slice(0, REPORT_TEXT) : text);

const checkStatus = (raw: unknown): Checked<AppStatus> => {
  const status = fieldsOf(raw);
  if (status === undefined) return refused("status is not an object");
  const { failure, parked, build } = status;
  let startFailure: StartFailure | null = null;
  if (failure !== null) {
    const fields = fieldsOf(failure);
    if (
      fields === undefined ||
      typeof fields["reason"] !== "string" ||
      !START_FAILURE_REASONS.has(fields["reason"]) ||
      typeof fields["message"] !== "string" ||
      !Array.isArray(fields["settings"]) ||
      fields["settings"].length > REPORT_ITEMS ||
      !fields["settings"].every((name) => typeof name === "string") ||
      !isTime(fields["at"])
    )
      return refused("status.failure is neither null nor a start failure");
    startFailure = {
      reason: fields["reason"] as StartFailure["reason"],
      message: clip(fields["message"]),
      settings: (fields["settings"] as ReadonlyArray<string>).map(clip),
      at: fields["at"],
    };
  }
  if (!Array.isArray(parked) || parked.length > REPORT_ITEMS)
    return refused(`status.parked is not a list of at most ${REPORT_ITEMS}`);
  const runs: Array<AppStatus["parked"][number]> = [];
  for (const each of parked) {
    const fields = fieldsOf(each);
    if (
      fields === undefined ||
      typeof fields["kind"] !== "string" ||
      !PARKED_KINDS.has(fields["kind"]) ||
      typeof fields["name"] !== "string" ||
      !isCount(fields["runs"])
    )
      return refused("an entry of status.parked is not parked runs");
    runs.push({
      kind: fields["kind"] as AppStatus["parked"][number]["kind"],
      name: clip(fields["name"]),
      runs: fields["runs"],
    });
  }
  if (build !== null && typeof build !== "string")
    return refused("status.build is neither null nor a string");
  return { ok: true, value: { failure: startFailure, parked: runs, build } };
};

const checkBatch = (raw: unknown): Checked<TelemetryBatch | null> => {
  if (raw === null) return { ok: true, value: null };
  const batch = fieldsOf(raw);
  if (batch === undefined) return refused("batch is neither null nor an object");
  const lists = [batch["spans"], batch["logs"], batch["runs"] ?? [], batch["steps"] ?? []];
  if (!lists.every(Array.isArray))
    return refused("batch's spans, logs, runs or steps are not lists");
  if (
    lists.reduce((total, list) => total + (list as ReadonlyArray<unknown>).length, 0) >
    TELEMETRY_ITEMS
  )
    return refused(`batch holds more than ${TELEMETRY_ITEMS} records`);
  if (batch["dropped"] !== undefined && !isCount(batch["dropped"]))
    return refused("batch.dropped is not a count");
  return { ok: true, value: raw as TelemetryBatch };
};

const checkEvents = (raw: unknown): Checked<ReadonlyArray<EmittedEvent> | undefined> => {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw) || raw.length > EVENTS_PER_ANSWER)
    return refused(`events is not a list of at most ${EVENTS_PER_ANSWER}`);
  const events: Array<EmittedEvent> = [];
  for (const each of raw) {
    const fields = fieldsOf(each);
    if (
      fields === undefined ||
      !isCount(fields["seq"]) ||
      typeof fields["name"] !== "string" ||
      typeof fields["id"] !== "string" ||
      !isTime(fields["occurredAt"]) ||
      (fields["member"] !== null && typeof fields["member"] !== "string") ||
      (fields["build"] !== undefined &&
        fields["build"] !== null &&
        typeof fields["build"] !== "string") ||
      (fields["account"] !== undefined &&
        fields["account"] !== null &&
        typeof fields["account"] !== "string")
    )
      return refused("an entry of events is not an emitted event");
    events.push({
      seq: fields["seq"],
      name: fields["name"],
      id: fields["id"],
      occurredAt: fields["occurredAt"],
      data: fields["data"],
      member: fields["member"] as string | null,
      ...(fields["build"] === undefined ? {} : { build: fields["build"] as string | null }),
      ...(fields["account"] === undefined ? {} : { account: fields["account"] as string | null }),
    });
  }
  return { ok: true, value: events };
};

export const checkReport = (raw: unknown): Checked<CallReport> => {
  const report = fieldsOf(raw);
  if (report === undefined) return refused("it is not an object");
  const { nextWakeAt, pagesChanged, eventsDropped } = report;
  if (nextWakeAt !== null && !isTime(nextWakeAt))
    return refused("nextWakeAt is neither null nor a time");
  if (typeof pagesChanged !== "boolean") return refused("pagesChanged is not true or false");
  const status = checkStatus(report["status"]);
  if (!status.ok) return status;
  const batch = checkBatch(report["batch"]);
  if (!batch.ok) return batch;
  const events = checkEvents(report["events"]);
  if (!events.ok) return events;
  let dropped: CallReport["eventsDropped"];
  if (eventsDropped !== undefined) {
    const fields = fieldsOf(eventsDropped);
    if (fields === undefined || !isCount(fields["count"]) || !isTime(fields["oldestAt"]))
      return refused("eventsDropped is not a count and a time");
    dropped = { count: fields["count"], oldestAt: fields["oldestAt"] };
  }
  return {
    ok: true,
    value: {
      nextWakeAt,
      pagesChanged,
      status: status.value,
      batch: batch.value,
      ...(events.value === undefined ? {} : { events: events.value }),
      ...(dropped === undefined ? {} : { eventsDropped: dropped }),
    },
  };
};
