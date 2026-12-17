import type { CloudDocumentContext } from "@executor-js/hosted-cloud-web/document";
import type { RpcCallError } from "alchemy/Rpc";
import type { Effect } from "effect";
import type { BuildReporting } from "./release.ts";

export type DocumentRead = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: ReadonlyArray<readonly [string, string]>;
  },
) => Promise<Response>;

export type DocumentRenderContext = Omit<CloudDocumentContext, "apiFetch">;

export interface DocumentHead {
  readonly status: number;
  readonly statusText: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly hasBody: boolean;
}

export type DashboardRenderer = BuildReporting & {
  readonly render: (
    request: Request,
    context: DocumentRenderContext,
    read: DocumentRead,
    body?: WritableStream<Uint8Array>,
  ) => Effect.Effect<DocumentHead | Response, RpcCallError>;
};
