import { Effect, Semaphore } from "effect";
import type {
  PackageRepository,
  PublisherIdentity,
  StoredBlob,
  StoredRecord,
} from "../contracts/repository.ts";

export const makeMemoryRepository = Effect.sync((): PackageRepository => {
  const publishers = new Map<string, PublisherIdentity>();
  const records = new Map<string, StoredRecord>();
  const blobs = new Map<string, StoredBlob>();
  const locks = new Map<string, Semaphore.Semaphore>();
  const lockFor = (owner: string) => {
    const existing = locks.get(owner);
    if (existing !== undefined) return existing;
    const created = Semaphore.makeUnsafe(1);
    locks.set(owner, created);
    return created;
  };
  const recordKey = (did: string, collection: string, rkey: string) =>
    `${did}\u0000${collection}\u0000${rkey}`;
  return {
    publisher: (owner) => Effect.sync(() => publishers.get(owner) ?? null),
    publisherByDid: (did) =>
      Effect.sync(() => [...publishers.values()].find((entry) => entry.did === did) ?? null),
    createPublisher: (identity) =>
      Effect.sync(() => {
        const existing = publishers.get(identity.owner);
        if (existing !== undefined) return existing;
        publishers.set(identity.owner, identity);
        return identity;
      }),
    setCustomHandle: (owner, handle) =>
      Effect.sync(() => {
        const identity = publishers.get(owner);
        if (identity === undefined) return null;
        if (handle !== null)
          for (const [holder, entry] of publishers)
            if (holder !== owner && entry.customHandle === handle)
              publishers.set(holder, { ...entry, customHandle: null });
        const updated = { ...identity, customHandle: handle };
        publishers.set(owner, updated);
        return updated;
      }),
    putRecord: (record) =>
      Effect.sync(() => {
        const key = recordKey(record.did, record.collection, record.rkey);
        const existing = records.get(key);
        if (existing !== undefined) return { created: false, record: existing };
        records.set(key, record);
        return { created: true, record };
      }),
    getRecord: (did, collection, rkey) =>
      Effect.sync(() => records.get(recordKey(did, collection, rkey)) ?? null),
    listRecords: (did, collection, prefix = "") =>
      Effect.sync(() =>
        [...records.values()]
          .filter(
            (record) =>
              record.did === did &&
              record.collection === collection &&
              record.rkey.startsWith(prefix),
          )
          .sort((left, right) => (left.rkey < right.rkey ? -1 : left.rkey > right.rkey ? 1 : 0)),
      ),
    listPublicRecords: (collection) =>
      Effect.sync(() =>
        [...records.values()]
          .filter((record) => record.collection === collection && record.visibility === "public")
          .sort((left, right) =>
            left.did !== right.did
              ? left.did < right.did
                ? -1
                : 1
              : left.rkey < right.rkey
                ? -1
                : left.rkey > right.rkey
                  ? 1
                  : 0,
          ),
      ),
    listPublishers: () => Effect.sync(() => [...publishers.values()]),
    putBlob: (blob) =>
      Effect.sync(() => {
        const key = `${blob.did}\u0000${blob.cid}`;
        const existing = blobs.get(key);
        if (existing === undefined) blobs.set(key, blob);
        else {
          const mimeType = existing.mimeType ?? blob.mimeType;
          const visibility =
            blob.visibility === "public" || existing.visibility === "public"
              ? "public"
              : existing.visibility;
          blobs.set(key, {
            ...existing,
            visibility,
            ...(mimeType === undefined ? {} : { mimeType }),
          });
        }
      }),
    getBlob: (did, cid) => Effect.sync(() => blobs.get(`${did}\u0000${cid}`) ?? null),
    removeOwner: (owner) =>
      Effect.sync(() => {
        publishers.delete(owner);
        for (const [key, record] of records) if (record.owner === owner) records.delete(key);
        for (const [key, blob] of blobs) if (blob.owner === owner) blobs.delete(key);
      }),
    withOwnerLock: (owner, work) => lockFor(owner).withPermit(work),
  };
});
