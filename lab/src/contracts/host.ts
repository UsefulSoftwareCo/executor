import { Schema, type Effect, type Redacted, type Scope } from "effect";
import type { HttpClient } from "effect/http";
import type { HttpApi, HttpApiClient, HttpApiGroup } from "effect/http-api";
import type { ClockControl, ClockHang } from "./clock.ts";
import type { Normaliser } from "../implementation/normalise.ts";

export interface ClientOptions {
  readonly credential?: "administrator" | "none";
  readonly origin?: string | null;
  readonly cookies?: "jar" | "none";
}

export interface McpTool {
  readonly name: string;
  readonly description?: string | undefined;
}

export interface McpSession {
  readonly listTools: Effect.Effect<ReadonlyArray<McpTool>, McpCallFailed>;
  readonly callTool: (
    name: string,
    input: Record<string, unknown>,
  ) => Effect.Effect<unknown, McpCallFailed>;
}

export class McpCallFailed extends Schema.TaggedError<McpCallFailed>()("McpCallFailed", {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class MissingSeam extends Schema.TaggedError<MissingSeam>()("MissingSeam", {
  host: Schema.String,
  seam: Schema.String,
}) {
  override get message() {
    return `${this.host} has no seam for this yet: ${this.seam}`;
  }
}

export interface Host<Job extends string = string> {
  readonly product: "local" | "self-host" | "cloud";
  readonly baseUrl: string;
  readonly clock: ClockControl;
  readonly normaliser: Normaliser;
  readonly administratorCredential: Redacted.Redacted<string>;
  readonly api: <Id extends string, Groups extends HttpApiGroup.Constraint>(
    api: HttpApi.HttpApi<Id, Groups>,
    options?: ClientOptions,
  ) => Effect.Effect<
    HttpApiClient.Client<Groups>,
    never,
    Exclude<HttpApiGroup.MiddlewareClient<Groups>, HttpClient.HttpClient>
  >;
  readonly http: (options?: ClientOptions) => Effect.Effect<HttpClient.HttpClient>;
  readonly mcp: Effect.Effect<McpSession, McpCallFailed, Scope.Scope>;
  readonly background: {
    readonly jobs: ReadonlyArray<Job>;
    readonly run: (job: Job) => Effect.Effect<void, ClockHang | MissingSeam>;
  };
}
