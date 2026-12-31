import { Effect, Option, Result, Schema } from "effect";
import { Base64, Hex } from "effect/encoding";
import type { SourceFiles } from "@executor-js/sdk/core";
import {
  CatalogAppSource,
  CatalogAppUpdates,
  CatalogListRefused,
  CatalogUpdateList,
  SignedCatalogList,
  type CatalogUpdatesFeed,
} from "../contracts/catalog-updates.ts";
import { catalogSourceDigest } from "./catalog-follow.ts";

const refused = (reason: CatalogListRefused["reason"]) => new CatalogListRefused({ reason });

const parsed = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  text: string,
) => Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text);

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => Hex.encode(new Uint8Array(digest))),
  );

const signedBy = (list: SignedCatalogList, key: string) =>
  Effect.promise(async () => {
    const [shared, signature] = [Base64.decode(key), Base64.decode(list.signature)];
    if (Result.isFailure(shared) || Result.isFailure(signature)) return false;
    try {
      const imported = await crypto.subtle.importKey(
        "spki",
        new Uint8Array(shared.success),
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      return await crypto.subtle.verify(
        { name: "Ed25519" },
        imported,
        new Uint8Array(signature.success),
        new TextEncoder().encode(list.signed),
      );
    } catch {
      return false;
    }
  });

const clockSkewMs = 10 * 60 * 1000;

export const readCatalogList = (input: {
  readonly feed: CatalogUpdatesFeed;
  readonly keys: ReadonlyArray<string>;
  readonly now: number;
  readonly newestSeen: number;
}) =>
  Effect.gen(function* () {
    const text = yield* input.feed.list.pipe(Effect.mapError(() => refused("unavailable")));
    const signed = parsed(SignedCatalogList, text);
    if (Option.isNone(signed)) return yield* refused("unsigned");
    const accepted = yield* Effect.forEach(input.keys, (key) => signedBy(signed.value, key));
    if (!accepted.includes(true)) return yield* refused("wrong-signature");
    const list = parsed(CatalogUpdateList, signed.value.signed);
    if (Option.isNone(list)) return yield* refused("unreadable");
    if (list.value.expiresAt <= input.now) return yield* refused("expired");
    if (list.value.signedAt > input.now + clockSkewMs) return yield* refused("not-yet-valid");
    if (list.value.signedAt < input.newestSeen) return yield* refused("older");
    return list.value;
  });

export const readCatalogUpdates = (feed: CatalogUpdatesFeed, list: CatalogUpdateList, id: string) =>
  Effect.gen(function* () {
    const expected = Object.hasOwn(list.apps, id) ? list.apps[id] : undefined;
    if (expected === undefined) return Option.none<CatalogAppUpdates>();
    const text = yield* feed.updates(id).pipe(Effect.mapError(() => refused("unavailable")));
    if ((yield* sha256(text)) !== expected) return yield* refused("record-differs");
    const updates = parsed(CatalogAppUpdates, text);
    if (Option.isNone(updates) || updates.value.package !== `@executor.sh/${id}`)
      return yield* refused("unreadable");
    return updates;
  });

export const readCatalogSource = (
  feed: CatalogUpdatesFeed,
  updates: CatalogAppUpdates,
  id: string,
) =>
  Effect.gen(function* () {
    const text = yield* feed.source(id).pipe(Effect.mapError(() => refused("unavailable")));
    const source = parsed(CatalogAppSource, text);
    if (Option.isNone(source) || source.value.package !== updates.package)
      return yield* refused("unreadable");
    const files: SourceFiles = source.value.files;
    if ((yield* catalogSourceDigest(files)) !== updates.digest)
      return yield* refused("source-differs");
    return files;
  });
