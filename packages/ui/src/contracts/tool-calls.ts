import { AppId, type Cursor } from "@executor-js/sdk";
import {
  ToolCallId,
  ToolCallKindFilter,
  ToolCallRange,
  ToolCallStatus,
} from "@executor-js/sdk/tool-call-log";
import { Option, Schema } from "effect";

export const defaultToolCallRange: ToolCallRange = "7d";

export type ToolCallSearch = {
  readonly q?: string | undefined;
  readonly range?: ToolCallRange | undefined;
  readonly member?: string | undefined;
  readonly app?: AppId | undefined;
  readonly kind?: ToolCallKindFilter | undefined;
  readonly status?: ToolCallStatus | undefined;
  readonly agent?: string | undefined;
  readonly connection?: string | undefined;
  readonly session?: string | undefined;
  readonly run?: string | undefined;
};

export type ActivitySearchChange = (
  next: Partial<ToolCallSearch>,
  options?: { readonly replace?: boolean },
) => void;

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const SearchText = Schema.NonEmptyString.check(Schema.isMaxLength(200));
const optional = <A>(schema: Schema.Decoder<A>, value: unknown): A | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value));

export function parseToolCallSearch(search: Record<string, unknown>): ToolCallSearch {
  return {
    q: optional(SearchText, search.q),
    range: optional(ToolCallRange, search.range),
    member: optional(Text, search.member),
    app: optional(AppId, search.app),
    kind: optional(ToolCallKindFilter, search.kind),
    status: optional(ToolCallStatus, search.status),
    agent: optional(Text, search.agent),
    connection: optional(Text, search.connection),
    session: optional(Text, search.session),
    run: optional(Text, search.run),
  };
}

export const searchedReference = (search: ToolCallSearch): ToolCallId | undefined =>
  optional(ToolCallId, search.q?.trim());

const filterNames = [
  "member",
  "app",
  "kind",
  "status",
  "agent",
  "connection",
  "session",
  "run",
] as const;
export type FilterName = (typeof filterNames)[number];
export const noFilters: Pick<ToolCallSearch, FilterName> = {
  member: undefined,
  app: undefined,
  kind: undefined,
  status: undefined,
  agent: undefined,
  connection: undefined,
  session: undefined,
  run: undefined,
};
export const activeFilters = (search: ToolCallSearch) =>
  filterNames.filter((name) => search[name] !== undefined);
export const appliedFilterCount = (search: ToolCallSearch) =>
  searchedReference(search) === undefined ? activeFilters(search).length : 0;

export interface ToolCallPageRequest {
  readonly cursor?: Cursor | undefined;
  readonly limit?: number | undefined;
  readonly once?: boolean | undefined;
}

export interface ToolCallPageQuery {
  readonly range: ToolCallRange;
  readonly member: string | undefined;
  readonly app: AppId | undefined;
  readonly kind: ToolCallKindFilter | undefined;
  readonly status: ToolCallStatus | undefined;
  readonly agent: string | undefined;
  readonly connection: string | undefined;
  readonly session: string | undefined;
  readonly run: string | undefined;
  readonly search: string | undefined;
  readonly cursor: Cursor | undefined;
  readonly limit: number | undefined;
}

const trimmed = (text: string | undefined) => {
  const value = text?.trim();
  return value === "" ? undefined : value;
};

export const toolCallPageQuery = (
  search: ToolCallSearch,
  page: ToolCallPageRequest = {},
): ToolCallPageQuery => ({
  range: search.range ?? defaultToolCallRange,
  member: search.member,
  app: search.app,
  kind: search.kind,
  status: search.status,
  agent: search.agent,
  connection: search.connection,
  session: search.session,
  run: search.run,
  search: trimmed(search.q),
  cursor: page.cursor,
  limit: page.limit,
});

export const anyToolCallSearch: ToolCallSearch = { range: "30d" };
export const anyToolCallRequest: ToolCallPageRequest = { limit: 1 };
