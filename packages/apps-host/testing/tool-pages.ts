import type { McpBackend } from "@executor-js/mcp";
import type { AppId, Cursor, ToolPage } from "@executor-js/sdk/core";
import { Effect } from "effect";

export const pagesRead = (
  backend: McpBackend<Error>,
  input: { readonly app: AppId; readonly limit: number; readonly atMost: number },
  cursor?: Cursor,
): Effect.Effect<ReadonlyArray<ToolPage>, Error> =>
  Effect.gen(function* () {
    const page = yield* backend.listTools({ app: input.app, limit: input.limit, cursor });
    if (page.next === undefined || input.atMost === 1) return [page];
    const rest = yield* pagesRead(backend, { ...input, atMost: input.atMost - 1 }, page.next);
    return [page, ...rest];
  });
