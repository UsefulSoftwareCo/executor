import { Duration, Schema, type Effect, type Fiber } from "effect";

export const hangAfter = Duration.seconds(120);
export const leftoverAfter = Duration.seconds(10);
export const quietAfter = Duration.millis(50);
export const requestHeader = "x-lab-request";

export class ClockHang extends Schema.TaggedError<ClockHang>()("ClockHang", {
  waitingFor: Schema.String,
  detail: Schema.Array(Schema.String),
}) {
  override get message() {
    return `The controlled clock waited ${Duration.format(hangAfter)} for ${this.waitingFor} and nothing settled.\n${this.detail.join("\n")}`;
  }
}

export class ClockMisuse extends Schema.TaggedError<ClockMisuse>()("ClockMisuse", {
  reason: Schema.String,
  detail: Schema.Array(Schema.String),
}) {
  override get message() {
    return `${this.reason}\n${this.detail.join("\n")}`;
  }
}

export interface PendingSleep {
  readonly deadline: number;
  readonly millis: number;
  readonly request: string | undefined;
  readonly site: string;
}

export interface ClockControl {
  readonly t0: number;
  readonly now: Effect.Effect<number>;
  readonly advance: (duration: Duration.Input) => Effect.Effect<void, ClockHang>;
  readonly settle: Effect.Effect<void, ClockHang>;
  readonly sleeping: (duration: Duration.Input, count?: number) => Effect.Effect<void, ClockHang>;
  readonly fork: <A, E, R>(
    work: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Fiber.Fiber<A, E>, ClockHang, R>;
  readonly pending: Effect.Effect<ReadonlyArray<PendingSleep>>;
}
