import { Effect, Schema } from "effect";
import { SqlClient, SqlError, type Statement } from "effect/sql";
import { AppId, OwnerId } from "@executor-js/sdk/core";
import { Collection, Did } from "../contracts/lexicons.ts";
import { PackageRegistryError, PackageVisibility } from "../contracts/registry.ts";
import type { PackageRepository, StoredRecord } from "../contracts/repository.ts";

export const migratePackageRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists executor_package_publishers (
    owner text primary key,
    did text not null unique,
    keys jsonb not null,
    custom_handle text unique,
    created_at timestamptz not null default now()
  )`;
  yield* sql`create table if not exists executor_package_records (
    did text not null,
    collection text not null,
    rkey text not null,
    cid text not null,
    record bytea not null,
    visibility text not null check (visibility in ('public', 'private')),
    owner text,
    app_id text,
    created_at timestamptz not null default now(),
    primary key (did, collection, rkey)
  )`;
  yield* sql`create table if not exists executor_package_blobs (
    did text not null,
    cid text not null,
    bytes bytea not null,
    mime_type text,
    visibility text not null check (visibility in ('public', 'private')),
    owner text,
    created_at timestamptz not null default now(),
    primary key (did, cid)
  )`;
});

export const migratePackageBlobMimeType = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table executor_package_blobs add column if not exists mime_type text`;
});

const Bytes = Schema.Uint8Array;
const PublisherRow = Schema.Struct({
  owner: OwnerId,
  did: Did,
  keys: Schema.Union([
    Schema.fromJsonString(Schema.Array(Schema.String)),
    Schema.Array(Schema.String),
  ]),
  custom_handle: Schema.NullOr(Schema.String),
});
const RecordRow = Schema.Struct({
  did: Did,
  collection: Collection,
  rkey: Schema.String,
  cid: Schema.String,
  record: Bytes,
  visibility: PackageVisibility,
  owner: Schema.NullOr(OwnerId),
  app_id: Schema.NullOr(AppId),
});
const BlobRow = Schema.Struct({
  did: Did,
  cid: Schema.String,
  bytes: Bytes,
  mime_type: Schema.optional(Schema.NullOr(Schema.String)),
  visibility: PackageVisibility,
  owner: Schema.NullOr(OwnerId),
});

const storage = () => new PackageRegistryError({ reason: "storage" });

export const makeSqlPackageRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows =
    <A>(schema: Schema.Codec<A, unknown>) =>
    (work: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>) =>
      work.pipe(
        Effect.map((result) =>
          result.map((row) => {
            const value = row as Record<string, unknown>;
            return {
              ...value,
              ...(value.record instanceof Uint8Array
                ? { record: new Uint8Array(value.record) }
                : {}),
              ...(value.bytes instanceof Uint8Array ? { bytes: new Uint8Array(value.bytes) } : {}),
            };
          }),
        ),
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(schema))),
        Effect.mapError(storage),
      );
  const first =
    <A>(schema: Schema.Codec<A, unknown>) =>
    (work: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>) =>
      rows(schema)(work).pipe(Effect.map((found) => found[0] ?? null));
  const toRecord = (row: typeof RecordRow.Type): StoredRecord => ({
    did: row.did,
    collection: row.collection,
    rkey: row.rkey,
    cid: row.cid,
    bytes: row.record,
    visibility: row.visibility,
    owner: row.owner,
    app: row.app_id,
  });
  const publisher = (row: typeof PublisherRow.Type | null) =>
    row === null
      ? null
      : { owner: row.owner, did: row.did, keys: row.keys, customHandle: row.custom_handle };
  const publisherWhere = (where: Statement.Fragment) =>
    first(PublisherRow)(
      sql`select owner, did, keys, custom_handle from executor_package_publishers where ${where}`,
    ).pipe(Effect.map(publisher));
  const getRecord = (did: string, collection: string, rkey: string) =>
    first(RecordRow)(
      sql`select did, collection, rkey, cid, record, visibility, owner, app_id from executor_package_records where did = ${did} and collection = ${collection} and rkey = ${rkey}`,
    ).pipe(Effect.map((row) => (row === null ? null : toRecord(row))));
  return {
    publisher: (owner) => publisherWhere(sql`owner = ${owner}`),
    publisherByDid: (did) => publisherWhere(sql`did = ${did}`),
    createPublisher: (identity) =>
      Effect.gen(function* () {
        yield* sql`insert into executor_package_publishers (owner, did, keys) values (${identity.owner}, ${identity.did}, ${JSON.stringify(identity.keys)}::jsonb) on conflict (owner) do nothing`.pipe(
          Effect.mapError(storage),
        );
        const stored = yield* publisherWhere(sql`owner = ${identity.owner}`);
        if (stored === null) return yield* storage();
        return stored;
      }),
    setCustomHandle: (owner, handle) =>
      Effect.gen(function* () {
        if (handle !== null)
          yield* sql`update executor_package_publishers set custom_handle = null where custom_handle = ${handle} and owner <> ${owner}`;
        yield* sql`update executor_package_publishers set custom_handle = ${handle} where owner = ${owner}`;
      }).pipe(
        sql.withTransaction,
        Effect.mapError(storage),
        Effect.andThen(publisherWhere(sql`owner = ${owner}`)),
      ),
    putRecord: (record) =>
      Effect.gen(function* () {
        const inserted =
          yield* sql`insert into executor_package_records (did, collection, rkey, cid, record, visibility, owner, app_id) values (${record.did}, ${record.collection}, ${record.rkey}, ${record.cid}, ${record.bytes}, ${record.visibility}, ${record.owner}, ${record.app}) on conflict (did, collection, rkey) do nothing returning rkey`.pipe(
            Effect.mapError(storage),
          );
        if (inserted.length > 0) return { created: true, record };
        const existing = yield* getRecord(record.did, record.collection, record.rkey);
        if (existing === null) return yield* storage();
        return { created: false, record: existing };
      }),
    getRecord,
    listRecords: (did, collection, prefix = "") =>
      rows(RecordRow)(
        sql`select did, collection, rkey, cid, record, visibility, owner, app_id from executor_package_records where did = ${did} and collection = ${collection} and starts_with(rkey, ${prefix}) order by rkey collate "C"`,
      ).pipe(Effect.map((found) => found.map(toRecord))),
    listPublicRecords: (collection) =>
      rows(RecordRow)(
        sql`select did, collection, rkey, cid, record, visibility, owner, app_id from executor_package_records where collection = ${collection} and visibility = 'public' order by did collate "C", rkey collate "C"`,
      ).pipe(Effect.map((found) => found.map(toRecord))),
    listPublishers: () =>
      rows(PublisherRow)(
        sql`select owner, did, keys, custom_handle from executor_package_publishers`,
      ).pipe(
        Effect.map((found) =>
          found.map((row) => ({
            owner: row.owner,
            did: row.did,
            keys: row.keys,
            customHandle: row.custom_handle,
          })),
        ),
      ),
    putBlob: (blob) =>
      sql`insert into executor_package_blobs (did, cid, bytes, mime_type, visibility, owner) values (${blob.did}, ${blob.cid}, ${blob.bytes}, ${blob.mimeType ?? null}, ${blob.visibility}, ${blob.owner}) on conflict (did, cid) do update set visibility = case when excluded.visibility = 'public' then 'public' else executor_package_blobs.visibility end, mime_type = coalesce(executor_package_blobs.mime_type, excluded.mime_type)`.pipe(
        Effect.asVoid,
        Effect.mapError(storage),
      ),
    getBlob: (did, cid) =>
      first(BlobRow)(
        sql`select did, cid, bytes, mime_type, visibility, owner from executor_package_blobs where did = ${did} and cid = ${cid}`,
      ).pipe(
        Effect.map((row) =>
          row === null
            ? null
            : {
                did: row.did,
                cid: row.cid,
                bytes: row.bytes,
                mimeType: row.mime_type ?? null,
                visibility: row.visibility,
                owner: row.owner,
              },
        ),
      ),
    removeOwner: (owner) =>
      Effect.gen(function* () {
        yield* sql`delete from executor_package_records where owner = ${owner}`;
        yield* sql`delete from executor_package_blobs where owner = ${owner}`;
        yield* sql`delete from executor_package_publishers where owner = ${owner}`;
      }).pipe(sql.withTransaction, Effect.mapError(storage)),
    withOwnerLock: (owner, work) =>
      sql`select pg_advisory_xact_lock(hashtext(${`executor_package_owner:${owner}`}))`.pipe(
        Effect.andThen(work),
        sql.withTransaction,
        Effect.mapError((error) => (error instanceof SqlError.SqlError ? storage() : error)),
      ),
  } satisfies PackageRepository;
});
