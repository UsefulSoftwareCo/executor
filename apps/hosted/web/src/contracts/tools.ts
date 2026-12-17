import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import type { AppId, ToolName, VersionId } from "@executor-js/sdk";
import type { ToolCatalog } from "@executor-js/ui/contracts/dashboard";
import { hydrated } from "@executor-js/ui/contracts/http";
import { currentQuery } from "@executor-js/ui/contracts/mutations";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import { Data, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { HostedClient } from "./api.ts";

class ToolKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly version?: VersionId | undefined;
}> {}
const toolsQuery = Atom.family((key: ToolKey) =>
  HostedClient.query(
    "tools",
    "index",
    hydrated({
      params: key,
      query: { version: key.version },
    }),
  ).pipe(revalidated, settles, currentQuery),
);
export const toolsAtom = (key: ConstructorParameters<typeof ToolKey>[0]) =>
  toolsQuery(new ToolKey(key));

const toolCatalogs = Atom.family((key: ToolKey) =>
  Atom.map(
    toolsQuery(key),
    AsyncResult.map((page): ToolCatalog => ({ tools: page.items, routers: page.routers })),
  ),
);
export const toolCatalogAtom = (key: ConstructorParameters<typeof ToolKey>[0]) =>
  toolCatalogs(new ToolKey(key));
class ToolDetailKey extends Data.Class<
  ConstructorParameters<typeof ToolKey>[0] & { readonly tool: ToolName }
> {}
const toolDetailQueries = Atom.family((key: ToolDetailKey) =>
  HostedClient.query(
    "tools",
    "get",
    hydrated({
      params: { organization: key.organization, app: key.app, tool: key.tool },
      query: { version: key.version },
    }),
  ).pipe(revalidated, settles),
);
const toolDetails = Atom.family((key: ToolDetailKey) =>
  settles(
    HostedClient.runtime.atom((get) =>
      get
        .result(toolDetailQueries(key))
        .pipe(Effect.catchTag("ToolNotFound", () => Effect.succeed(undefined))),
    ),
  ),
);
export const toolDetailAtom = (key: ConstructorParameters<typeof ToolDetailKey>[0]) =>
  toolDetails(new ToolDetailKey(key));

const connectionToolLists = Atom.family((key: ToolKey) =>
  Atom.map(
    toolsQuery(key),
    AsyncResult.map((index) => index.items),
  ),
);
export const connectionToolListAtom = (key: ConstructorParameters<typeof ToolKey>[0]) =>
  connectionToolLists(new ToolKey(key));
