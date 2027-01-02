import type { Effect, Redacted } from "effect";
import { Schema } from "effect";
import type { Mail, StandIn } from "../implementation/stand-ins.ts";

export const cloudDefaults = {
  readyWithinSeconds: 600,
  stopWithinSeconds: 30,
  stage: "lab",
  siteOrigin: "http://localhost:5395",
  publishedRelease: "2.0.0-beta.0",
} as const;

export const cloudStandIns = ["google", "github", "resend", "context", "autumn", "workos"] as const;
export type CloudStandInName = (typeof cloudStandIns)[number];

export interface CloudOptions {
  readonly checkout: string;
  readonly directory: string;
  readonly logFile: string;
  readonly template?: string;
  readonly dashboard?: "built" | "source";
  readonly readyWithinSeconds?: number;
  readonly keepDirectory?: boolean;
  readonly persistent?: boolean;
  readonly signInFile?: string;
  readonly onLine?: (line: string) => Effect.Effect<void>;
  readonly environment?: Readonly<Record<string, string>>;
}

export interface CloudTimings {
  readonly standInsMs: number;
  readonly postgresMs: number;
  readonly preparedMs: number;
  readonly plannedMs: number;
  readonly readyMs: number;
}

export interface CloudInstance {
  readonly url: string;
  readonly apiUrl: string;
  readonly appUiUrl: string;
  readonly databaseUrl: Redacted.Redacted<string>;
  readonly workers: Readonly<Record<string, string>>;
  readonly standIns: Readonly<Record<CloudStandInName, StandIn>>;
  readonly mail: {
    readonly sentTo: (address: string) => Effect.Effect<ReadonlyArray<Mail>, unknown>;
    readonly next: (address: string, after: number) => Effect.Effect<Mail, unknown>;
  };
  readonly directory: string;
  readonly logFile: string;
  readonly pid: number;
  readonly timings: CloudTimings;
  readonly stop: Effect.Effect<void>;
}

export class CloudStartFailed extends Schema.TaggedError<CloudStartFailed>()("CloudStartFailed", {
  reason: Schema.Literals([
    "prepare",
    "stand-ins",
    "postgres",
    "spawn",
    "plan-failed",
    "part-failed",
    "exited",
    "hung",
  ]),
  detail: Schema.String,
  logFile: Schema.String,
}) {
  override get message() {
    return `Cloud did not become ready (${this.reason}): ${this.detail}. Log: ${this.logFile}`;
  }
}
