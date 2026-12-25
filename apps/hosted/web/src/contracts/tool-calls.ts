import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import {
  toolCallPageQuery,
  type ToolCallPageQuery,
  type ToolCallPageRequest,
  type ToolCallSearch,
} from "@executor-js/ui/contracts/tool-calls";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import type { ToolCallQuery, ToolCallRange } from "@executor-js/sdk/tool-call-log";
import { Data, identity } from "effect";
import { Atom } from "effect/reactivity";
import { HostedClient } from "./api.ts";
import { protectedQuery } from "./protected-query.ts";

export class ToolCallPageKey extends Data.Class<
  {
    readonly organization: OrganizationReference;
    readonly once: boolean;
  } & ToolCallPageQuery
> {}

export const toolCallPageKey = (
  organization: OrganizationReference,
  search: ToolCallSearch,
  page: ToolCallPageRequest = {},
) =>
  new ToolCallPageKey({
    organization,
    once: page.once === true,
    ...toolCallPageQuery(search, page),
  });

const endsWhenLeft = Atom.setIdleTTL(0);

export const toolCallPageAtom = Atom.family((key: ToolCallPageKey) => {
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
  const whenLeft = key.once ? endsWhenLeft : identity;
  return HostedClient.query(
    "toolCalls",
    "list",
    hydrated({ params: { organization: key.organization }, query }),
  ).pipe(key.once ? endsWhenLeft : revalidated, settles, whenLeft, protectedQuery, whenLeft);
});

export class ToolCallFiltersKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly range: ToolCallRange;
}> {}
export const toolCallFiltersAtom = Atom.family(({ organization, range }: ToolCallFiltersKey) =>
  HostedClient.query(
    "toolCalls",
    "filters",
    hydrated({ params: { organization }, query: { range } }),
  ).pipe(revalidated, settles, protectedQuery),
);
