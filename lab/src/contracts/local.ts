import type { Effect, Redacted } from "effect";
import { Schema } from "effect";

export const localDefaults = {
  readyWithinSeconds: 180,
  stopWithinSeconds: 10,
  requestWithinSeconds: 15,
} as const;

export interface LocalOptions {
  readonly checkout: string;
  readonly dataDirectory: string;
  readonly logFile: string;
  readonly browserOrigin?: string;
  readonly readyWithinSeconds?: number;
  readonly environment?: Readonly<Record<string, string>>;
}

export interface LocalInstance {
  readonly url: string;
  readonly origin: string;
  readonly mcpUrl: string;
  readonly apiKeyFile: string;
  readonly logFile: string;
  readonly pid: number;
  readonly tools: ReadonlyArray<string>;
  readonly apiKey: Effect.Effect<Redacted.Redacted<string>, LocalRequestFailed>;
  readonly signInLink: Effect.Effect<Redacted.Redacted<string>, LocalRequestFailed>;
  readonly personLink: Effect.Effect<Redacted.Redacted<string>, LocalRequestFailed>;
  readonly stop: Effect.Effect<void>;
  readonly down: Effect.Effect<void>;
  readonly up: Effect.Effect<void, LocalStartFailed>;
}

export class LocalStartFailed extends Schema.TaggedError<LocalStartFailed>()("LocalStartFailed", {
  reason: Schema.Literals(["spawn-failed", "exited", "hung", "not-ready"]),
  detail: Schema.String,
  logFile: Schema.String,
}) {
  override get message() {
    return `The Local instance did not become ready (${this.reason}): ${this.detail}. Log: ${this.logFile}`;
  }
}

export class LocalRequestFailed extends Schema.TaggedError<LocalRequestFailed>()(
  "LocalRequestFailed",
  {
    operation: Schema.Literals(["read-key", "sign-in-link", "mcp"]),
    detail: Schema.String,
  },
) {
  override get message() {
    return `${this.operation} failed: ${this.detail}`;
  }
}

export const LocalAddress = Schema.Struct({
  url: Schema.String,
  browserOrigin: Schema.optional(Schema.String),
});

export const LocalKeys = Schema.Struct({ apiKey: Schema.String });

export const SignInLink = Schema.Struct({ url: Schema.String });
