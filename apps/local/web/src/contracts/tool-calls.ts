import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import {
  toolCallPageQuery,
  type ToolCallPageQuery,
  type ToolCallPageRequest,
  type ToolCallSearch,
} from "@executor-js/ui/contracts/tool-calls";
import type { ToolCallQuery, ToolCallRange } from "@executor-js/sdk/tool-call-log";
import { Data } from "effect";
import { Atom } from "effect/reactivity";
import { DashboardClient } from "./api.ts";

class ToolCallPageKey extends Data.Class<ToolCallPageQuery> {}

const toolCallPages = Atom.family((key: ToolCallPageKey) => {
  const query: ToolCallQuery = {
    range: key.range,
    member: key.member,
    app: key.app,
    kind: key.kind,
    status: key.status,
    agent: key.agent,
    connection: key.connection,
    session: key.session,
    run: key.run,
    search: key.search,
    cursor: key.cursor,
    limit: key.limit,
  };
  return DashboardClient.query("toolCalls", "list", hydrated({ query })).pipe(revalidated, settles);
});

export const toolCallPageAtom = (search: ToolCallSearch, page: ToolCallPageRequest = {}) =>
  toolCallPages(new ToolCallPageKey(toolCallPageQuery(search, page)));

export const toolCallFiltersAtom = Atom.family((range: ToolCallRange) =>
  DashboardClient.query("toolCalls", "filters", hydrated({ query: { range } })).pipe(
    revalidated,
    settles,
  ),
);
