import { Effect, JsonPointer, Schema } from "effect";
import { hostCrypto, type HostCrypto } from "./host-crypto.ts";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import { type Json, JsonObject, StorageError } from "../contracts/shared.ts";
import { invocationEntries, type AppAccounts } from "../contracts/apps.ts";
import type { AppId, OwnerId, VersionId } from "../contracts/shared.ts";
import {
  type Tool,
  type ToolRouter,
  type ToolSearchInput,
  type ToolSearchItem,
  type ToolSearchListing,
  type ToolSearchPage,
} from "../contracts/tools.ts";
import type { Executor } from "../contracts/executor.ts";
import type { ToolListing } from "./listings.ts";
import { restoreTool, shareListing, type StoredTool } from "./listing-json.ts";
import type { InvocationSnapshot } from "./tools.ts";
import { scopedSelection } from "./selection.ts";
import type {
  OutlinedInput,
  RankedTarget,
  SearchToolRow,
  ToolSearchStore,
} from "./tool-search-store.ts";

export const words = (text: string): Array<string> =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, " ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .map(stem);

const stem = (word: string) =>
  word.length > 4 && word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
      ? word.slice(0, -1)
      : word;

const inputText = (tool: Tool): ReadonlyArray<string> => {
  const input: JsonObject = Schema.is(JsonObject)(tool.inputSchema) ? tool.inputSchema : {};
  const ref = typeof input.$ref === "string" ? input.$ref : undefined;
  const reference = ref?.match(/^#\/(?:\$defs|definitions)\/([^/]+)$/)?.[1];
  const definitions = { ...objectOf(input.definitions), ...objectOf(input.$defs) };
  const properties = objectOf(
    ref === undefined
      ? input.properties
      : reference === undefined
        ? undefined
        : objectOf(definitions[JsonPointer.unescapeToken(reference)]).properties,
  );
  return Object.entries(properties).flatMap(([name, property]) => {
    const description = objectOf(property).description;
    return typeof description === "string" ? [name, description] : [name];
  });
};
const objectOf = (value: unknown): JsonObject => (Schema.is(JsonObject)(value) ? value : {});

const encoder = new TextEncoder();

const toolTerms = (listing: ToolListing, tool: Tool) => {
  const root = listing.routers.find((router) => router.path === "");
  const router =
    tool.router === undefined
      ? undefined
      : listing.routers.find((candidate) => candidate.path === tool.router);
  return [
    root?.title ?? "",
    root?.description ?? "",
    tool.name,
    tool.title ?? "",
    tool.description,
    ...inputText(tool),
    router?.title ?? "",
    router?.description ?? "",
  ].flatMap(words);
};

type ListingHead = {
  readonly listing: ToolSearchListing;
  readonly owner: OwnerId;
  readonly app: AppId;
  readonly version: VersionId;
  readonly target: string;
  readonly at: number;
};

export const makeToolSearch = (options: {
  readonly store: ToolSearchStore;
  readonly crypto: HostCrypto;
}) => {
  const { store } = options;
  const digest = (text: string) =>
    options.crypto.digest.digest(Digest.sha256, encoder.encode(text)).pipe(Effect.map(Hex.encode));
  const target = (accounts: AppAccounts) => {
    const named = invocationEntries(accounts)
      .filter(([, ids]) => ids.length > 0)
      .map(([slot, ids]) => [slot, [...new Set(ids)].sort()] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return digest(JSON.stringify(accounts.user === undefined ? ["app", named] : named));
  };
  const stateTarget = (state: InvocationSnapshot) =>
    target(scopedSelection(state.version.requirements.accounts, state.accounts, state.scope));
  const writeListing = (head: ListingHead, listing: ToolListing) =>
    Effect.gen(function* () {
      const content = yield* rows(listing);
      const digested = yield* digest(
        [
          JSON.stringify(listing.routers),
          ...content.tools.flatMap((row) => [
            row.name,
            row.signature,
            String(row.readOnly),
            String(row.tool.kindConfirmed === true),
            row.tool.title ?? "",
            row.terms.join(" "),
          ]),
        ].join("\n"),
      );
      yield* store.write({ ...head, digest: digested, routers: listing.routers }, content);
    }).pipe(
      Effect.withSpan("sdk.tools.search.write", {
        attributes: { "executor.app.id": head.app, "executor.tools": listing.items.length },
      }),
    );
  const definitionDigests = new WeakMap<object, string>();
  const signatures = new WeakMap<Tool, string>();
  const rows = (listing: ToolListing) =>
    Effect.gen(function* () {
      const { stored } = shareListing(listing);
      const definitionDigest = Effect.fnUntraced(function* (position: number) {
        const definition: Json | undefined = stored.definitions[position];
        const known =
          typeof definition === "object" && definition !== null
            ? definitionDigests.get(definition)
            : undefined;
        if (known !== undefined) return known;
        const computed = yield* digest(JSON.stringify(definition ?? null));
        if (typeof definition === "object" && definition !== null)
          definitionDigests.set(definition, computed);
        return computed;
      });
      const derived: Array<SearchToolRow> = [];
      for (const [index, tool] of listing.items.entries()) {
        const kept: StoredTool = stored.tools[index] ?? tool;
        const positions = new Set<number>();
        const digested = (schema: JsonObject | undefined) =>
          Effect.gen(function* () {
            if (schema === undefined) return null;
            const named: Array<[string, string]> = [];
            for (const [name, at] of Object.entries(objectOf(schema.$defs)))
              if (typeof at === "number") {
                positions.add(at);
                named.push([name, yield* definitionDigest(at)]);
              }
            return { ...schema, $defs: Object.fromEntries(named) };
          });
        const shared = new Set(kept.shared ?? []);
        const input = shared.has("inputSchema") ? yield* digested(kept.inputSchema) : null;
        const output = shared.has("outputSchema") ? yield* digested(kept.outputSchema) : null;
        let signature = signatures.get(tool);
        if (signature === undefined) {
          signature = yield* digest(
            JSON.stringify([
              tool.description,
              tool.router ?? null,
              input ?? kept.inputSchema,
              output ?? kept.outputSchema ?? null,
            ]),
          );
          signatures.set(tool, signature);
        }
        derived.push({
          name: tool.name,
          readOnly: tool.readOnly === true,
          terms: toolTerms(listing, tool),
          signature,
          tool: kept,
          definitions: [...positions].sort((left, right) => left - right),
        });
      }
      return { tools: derived, definitions: stored.definitions };
    });
  const outlinedInput = ({ properties, required }: OutlinedInput) => ({
    type: "object",
    ...(required === null ? {} : { required }),
    ...(properties === null
      ? {}
      : { properties: Object.fromEntries(properties.map((key) => [key, true])) }),
  });
  const outlined = (
    named: ToolSearchInput["targets"],
    targets: ReadonlyArray<RankedTarget>,
    limits: NonNullable<ToolSearchInput["outline"]>,
  ) =>
    Effect.map(store.outline({ targets, ...limits }), (found): ToolSearchPage => {
      const present = new Map(found.map((listed) => [listed.target, listed]));
      const items = found.flatMap((listed) => {
        const app = named[listed.target]?.app;
        return app === undefined
          ? []
          : listed.tools.map(({ name, readOnly, accountInput, ...input }): ToolSearchItem => ({
              target: listed.target,
              also: [],
              tool: {
                app,
                version: listed.version,
                name,
                description: "",
                ...(readOnly ? { readOnly } : {}),
                inputSchema:
                  accountInput === null
                    ? outlinedInput(input)
                    : {
                        ...outlinedInput(input),
                        anyOf: [
                          {
                            type: "object",
                            properties: {
                              accountId: { type: "string" },
                              input: outlinedInput(accountInput),
                            },
                            required: ["accountId", "input"],
                          },
                        ],
                      },
              },
            }));
      });
      const unlisted = targets.map((_, index) => {
        const listed = present.get(index);
        return listed === undefined ? 0 : Math.max(0, listed.total - listed.tools.length);
      });
      return {
        items,
        remaining: unlisted.reduce((sum, count) => sum + count, 0),
        missing: targets.flatMap((_, index) => (present.has(index) ? [] : [index])),
        unlisted,
        ...(limits.appDescription === undefined
          ? {}
          : {
              appDescriptions: targets.map(
                (_, index) => present.get(index)?.appDescription ?? undefined,
              ),
            }),
      };
    });
  const present = (named: ToolSearchInput["targets"], targets: ReadonlyArray<RankedTarget>) =>
    Effect.map(
      outlined(named, targets, { tools: 1, described: 0 }),
      ({ items, missing }): ToolSearchPage => ({
        items: [],
        remaining: 0,
        missing,
        lists: items.map(({ target }) => target),
      }),
    );
  return {
    listing: (state: InvocationSnapshot, listing: ToolSearchListing) =>
      Effect.flatMap(stateTarget(state), (target) => store.listing(listing, target)),
    listings: (
      wanted: ReadonlyArray<{
        readonly state: InvocationSnapshot;
        readonly listing: ToolSearchListing;
      }>,
    ) =>
      Effect.forEach(wanted, ({ state, listing }) =>
        Effect.map(stateTarget(state), (target) => ({ listing, target })),
      ).pipe(Effect.flatMap(store.listings)),
    revive: store.revive,
    write: (state: InvocationSnapshot, id: ToolSearchListing, listing: ToolListing, at: number) =>
      Effect.flatMap(stateTarget(state), (digested) =>
        writeListing(
          {
            listing: id,
            owner: state.app.owner,
            app: state.app.id,
            version: state.version.id,
            target: digested,
            at,
          },
          listing,
        ),
      ),
    index: (
      head: Omit<ListingHead, "target"> & { readonly accounts: AppAccounts },
      listing: ToolListing,
    ) =>
      Effect.flatMap(target(head.accounts), (digested) =>
        writeListing({ ...head, target: digested }, listing),
      ),
    indexAt: (head: ListingHead, listing: ToolListing) => writeListing(head, listing),
    page: (input: Parameters<Executor["tools"]["search"]>[0]) =>
      Effect.gen(function* () {
        if (input.takesAccount === true)
          return {
            items: [],
            remaining: 0,
            missing: [],
            lists: yield* store.takesAccount(input.targets),
          } satisfies ToolSearchPage;
        const terms = [...new Set(words(input.query))];
        const targets = yield* Effect.forEach(
          input.targets,
          ({ accounts, target: given, ...rest }) =>
            Effect.map(
              given === undefined ? target(accounts) : Effect.succeed(given),
              (digested) => ({
                ...rest,
                target: digested,
                labels: rest.labels.flatMap(words),
              }),
            ),
        );
        if (input.presence === true) return yield* present(input.targets, targets);
        if (input.outline !== undefined)
          return yield* outlined(input.targets, targets, input.outline);
        const ranked = yield* store.page({
          terms,
          targets,
          offset: input.offset,
          limit: input.limit,
          omitOutput: input.omitOutput === true,
        });
        const definitions = new Map(
          ranked.definitions.map(([listing, position, definition]) => [
            `${listing}\u0000${position}`,
            definition,
          ]),
        );
        const routers = new Map<string, ToolRouter>();
        for (const [listing, router] of ranked.routers) {
          const key = `${listing}\u0000${router.path}`;
          if (!routers.has(key)) routers.set(key, router);
        }
        const items: Array<ToolSearchItem> = [];
        for (const item of ranked.items) {
          const tool = restoreTool(item.tool, (position) =>
            definitions.get(`${item.listing}\u0000${position}`),
          );
          if (tool === undefined) return yield* Effect.fail(new StorageError());
          items.push({
            target: item.target,
            also: item.ordinals.filter((ordinal) => ordinal !== item.target),
            tool,
            router:
              tool.router === undefined
                ? undefined
                : routers.get(`${item.listing}\u0000${tool.router}`),
          });
        }
        yield* Effect.annotateCurrentSpan({
          "executor.search.targets": input.targets.length,
          "executor.search.matches": ranked.total,
          "executor.search.offset": input.offset,
          "executor.search.limit": input.limit,
          "executor.search.items": items.length,
          "executor.search.missing": ranked.missing.length,
        });
        const result: ToolSearchPage = {
          items,
          remaining: Math.max(0, ranked.total - input.offset - items.length),
          missing: ranked.missing,
        };
        return result;
      }).pipe(Effect.withSpan("sdk.tools.search")),
  };
};
export type ToolSearch = ReturnType<typeof makeToolSearch>;

export const toolSearchIndex = (store: ToolSearchStore) =>
  Effect.map(hostCrypto, (crypto) => makeToolSearch({ store, crypto }).index);

export const toolSearchIndexAt = (store: ToolSearchStore) =>
  Effect.map(hostCrypto, (crypto) => makeToolSearch({ store, crypto }).indexAt);
