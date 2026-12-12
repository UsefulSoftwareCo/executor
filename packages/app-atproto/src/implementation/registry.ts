import { Clock, Effect, Option, Redacted, Result, Schema } from "effect";
import {
  isListingSkillName,
  listingSkills,
  PackageName,
  packageLabel,
  packageScope,
  registryListingLookupNames,
  SourceFilePath,
  type AppId,
  type OwnerId,
} from "@executor-js/sdk/core";
import { isPrivateHostname, type HostEgress } from "@executor-js/utils/url-policy";
import {
  AttestationRecord,
  bundleMimeType,
  collections,
  Did,
  Handle,
  iconMimeTypes,
  LabelRecord,
  maxIconBytes,
  maxPreviewBytes,
  maxReadmeBytes,
  maxScreenshotBytes,
  maxScreenshots,
  PackageRecord,
  previewMimeType,
  readmeMimeType,
  RecordKey,
  VersionRecord,
  type AspectRatio,
  type BlobRef,
  type Collection,
  type IconMimeType,
  type Integrity,
  type LabelValue,
  type ScreenshotMimeType,
  type VersionManifest,
  type VersionScreenshot,
} from "../contracts/lexicons.ts";
import {
  handleVerificationPath,
  PackageRegistryError,
  previewPageUrl,
  skillBaseUrl,
  type ActiveLabel,
  type BundleView,
  type DidDocument,
  type ExploreListing,
  type LabelPayload,
  type PackageFailure,
  type PackageView,
  type PackageVisibility,
  type PublisherIdentityView,
  type ResolvedVersion,
  type ResolveQuery,
  type ScreenshotView,
  type SkillView,
} from "../contracts/registry.ts";
import type {
  PackageRepository,
  PublisherIdentity,
  StoredRecord,
} from "../contracts/repository.ts";
import { fromBase64, sha256, toBase32, utf8 } from "./bytes.ts";
import {
  packBundle,
  previewFormat,
  readBundleFile,
  unpackBundle,
  verifyBundle,
  type BundleFile,
} from "./bundle.ts";
import { Cid, cidFor } from "./cid.ts";
import {
  documentFor,
  documentHandles,
  documentKeys,
  documentPds,
  didWebHost,
  fetchJson,
  fetchPublic,
  hostedPublisherDid,
  plcDirectory,
  registryDid,
  resolveRemoteDocument,
  resolveRemoteHandle,
} from "./did.ts";
import { deriveSigningKey, publicKeyFromMultikey, type SigningKey } from "./keys.ts";
import {
  decodeRecord,
  recordCid,
  signRecord,
  verifyRecordSignature,
  type JsonValue,
} from "./records.ts";
import { compareVersions, parseRequest, parseVersion } from "./semver.ts";

export const maxBundleBytes = 16 * 1024 * 1024;
const maxListPages = 20;
const maxRecordPage = 1024 * 1024;
const maxVersionRecordBytes = 960 * 1024;
const recordPageBudget = maxRecordPage - 64 * 1024;

const fail = (reason: PackageFailure, dids?: { expectedDid?: string; actualDid?: string }) =>
  Effect.fail(new PackageRegistryError({ reason, ...dids }));

/** Top-level domains ATProto handles may not use: https://atproto.com/specs/handle */
const disallowedTlds = new Set([
  "alt",
  "arpa",
  "example",
  "internal",
  "invalid",
  "local",
  "localhost",
  "onion",
]);

export interface PackageHandles {
  readonly authoritative: (handle: string) => boolean;
  readonly owner: (handle: string) => Effect.Effect<OwnerId | null, PackageRegistryError>;
  readonly handle: (owner: OwnerId) => Effect.Effect<string | null, PackageRegistryError>;
  readonly handles?: (
    owners: ReadonlyArray<OwnerId>,
  ) => Effect.Effect<ReadonlyMap<OwnerId, string>, PackageRegistryError>;
}

export interface PackageRegistryOptions {
  readonly origin: string;
  readonly repository: PackageRepository;
  readonly secret: Redacted.Redacted<string>;
  readonly egress: HostEgress;
  readonly handles: PackageHandles;
  readonly plcDirectory?: string;
}

export interface PackageReader {
  readonly owner: OwnerId;
  readonly privateBundleUrl: (did: Did, cid: string) => string;
}

export interface PublishIconInput {
  readonly bytes: Uint8Array;
  readonly mimeType: IconMimeType;
}

const allowedIconMimeTypeSet: ReadonlySet<string> = new Set(iconMimeTypes);

const screenshotMimeForPath = (path: string): ScreenshotMimeType | undefined => {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return undefined;
};

const validImageMagic = (bytes: Uint8Array, mimeType: ScreenshotMimeType): boolean => {
  if (mimeType === "image/png")
    return (
      bytes.length >= 24 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  if (mimeType === "image/jpeg") return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
  return (
    bytes.length >= 16 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
};

const validDimensions = (width: number, height: number): AspectRatio | undefined =>
  Number.isInteger(width) &&
  Number.isInteger(height) &&
  width >= 1 &&
  height >= 1 &&
  width <= 16_384 &&
  height <= 16_384
    ? { width, height }
    : undefined;

const imageDimensions = (
  bytes: Uint8Array,
  mimeType: ScreenshotMimeType,
): AspectRatio | undefined => {
  if (mimeType === "image/png") {
    if (bytes.length < 24) return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return validDimensions(view.getUint32(16, false), view.getUint32(20, false));
  }
  if (mimeType === "image/webp") {
    if (bytes.length < 30) return undefined;
    const tag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (tag === "VP8X") {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return validDimensions(width, height);
    }
    if (tag === "VP8L" && bytes[20] === 0x2f) {
      const bits =
        bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | ((bytes[24]! & 0xff) << 24);
      return validDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (tag === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
      return validDimensions(width, height);
    }
    return undefined;
  }
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos]!;
    pos += 1;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
      continue;
    if (pos + 2 > bytes.length) break;
    const size = (bytes[pos]! << 8) | bytes[pos + 1]!;
    if (size < 2 || pos + size > bytes.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && pos + 7 <= bytes.length) {
      const height = (bytes[pos + 3]! << 8) | bytes[pos + 4]!;
      const width = (bytes[pos + 5]! << 8) | bytes[pos + 6]!;
      return validDimensions(width, height);
    }
    pos += size;
  }
  return undefined;
};

const normalizeScreenshotPath = (raw: string) =>
  raw
    .trim()
    .replace(/^\.\/+/u, "")
    .replace(/^\/+/u, "");

const declaredScreenshotSpecs = (
  files: ReadonlyArray<BundleFile>,
): ReadonlyArray<{ readonly path: string; readonly alt?: string }> | undefined => {
  const manifestFile = files.find((file) => file.path === "package.json");
  if (manifestFile === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(manifestFile.bytes));
    if (typeof parsed !== "object" || parsed === null || !("executor" in parsed)) return undefined;
    const executor = (parsed as Record<string, unknown>).executor;
    if (typeof executor !== "object" || executor === null || !("screenshots" in executor))
      return undefined;
    const raw = (executor as Record<string, unknown>).screenshots;
    if (!Array.isArray(raw)) return undefined;
    const specs: Array<{ readonly path: string; readonly alt?: string }> = [];
    for (const item of raw) {
      if (typeof item === "string") {
        const path = normalizeScreenshotPath(item);
        if (path !== "") specs.push({ path });
      } else if (typeof item === "object" && item !== null && "path" in item) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.path !== "string") continue;
        const path = normalizeScreenshotPath(rec.path);
        const alt = typeof rec.alt === "string" ? rec.alt.trim().slice(0, 500) : undefined;
        if (path !== "") specs.push(alt !== undefined && alt !== "" ? { path, alt } : { path });
      }
      if (specs.length >= maxScreenshots) break;
    }
    return specs;
  } catch {
    return undefined;
  }
};

export const decodeDataUriIcon = (src: string): PublishIconInput | undefined => {
  const match = /^data:([^;,]+)(?:;charset=[^;,]+)?(;base64)?,(.*)$/su.exec(src);
  if (match === null) return undefined;
  const mimeType = match[1]!.trim().toLowerCase();
  if (!allowedIconMimeTypeSet.has(mimeType)) return undefined;
  const body = match[3]!;
  let bytes: Uint8Array | undefined;
  if (match[2] === ";base64") {
    bytes = fromBase64(body.replaceAll(/\s+/gu, ""));
  } else {
    try {
      bytes = utf8(decodeURIComponent(body));
    } catch {
      return undefined;
    }
  }
  if (bytes === undefined || bytes.length === 0 || bytes.length > maxIconBytes) return undefined;
  return { bytes, mimeType: mimeType as IconMimeType };
};

export interface PublishVersionInput {
  readonly owner: OwnerId;
  readonly app: AppId;
  readonly privateBundleUrl: PackageReader["privateBundleUrl"];
  readonly handle: string;
  readonly name: PackageName;
  readonly manifest: VersionManifest;
  readonly files: ReadonlyArray<BundleFile>;
  readonly icon?: PublishIconInput;
  readonly preview?: ReadonlyArray<BundleFile>;
  readonly commit?: string;
  readonly visibility: PackageVisibility;
}

interface Fetched {
  readonly uri: string;
  readonly cid: string;
  readonly value: JsonValue;
  readonly visibility: PackageVisibility;
}

interface RepoView {
  readonly did: Did;
  readonly keys: ReadonlyArray<Uint8Array>;
  readonly local: PublisherIdentity | null;
  readonly record: (
    collection: Collection,
    rkey: string,
  ) => Effect.Effect<Fetched | null, PackageRegistryError>;
  readonly list: (
    collection: Collection,
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<Fetched>, PackageRegistryError>;
  readonly blob: (cid: Cid) => Effect.Effect<Uint8Array | null, PackageRegistryError>;
  readonly blobUrl: (cid: Cid) => string;
  readonly previewUrl: (cid: Cid) => string;
  readonly skillUrl: (versionRkey: string, skill: string) => string;
}

const atUri = (did: string, collection: Collection, rkey: string) =>
  `at://${did}/${collection}/${rkey}`;
const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);

const getBlobUrl = (pds: string, did: Did, cid: Cid) =>
  `${pds.replace(/\/$/u, "")}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: cid.toString() }).toString()}`;

const lapsedHandleFailures = new Set<PackageFailure>([
  "handle-mismatch",
  "network",
  "invalid-response",
  "not-found",
]);

const RemoteRecord = Schema.Struct({
  uri: Schema.String,
  cid: Schema.String,
  value: Schema.Unknown,
});
const RemoteList = Schema.Struct({
  records: Schema.Array(RemoteRecord),
  cursor: Schema.optional(Schema.String),
});

const ensureVisible =
  (viewer: OwnerId | null) => (row: { visibility: PackageVisibility; owner: OwnerId | null }) =>
    row.visibility === "public" || (viewer !== null && row.owner === viewer);

export const effectiveLabels = (
  labels: ReadonlyArray<{
    readonly rkey: string;
    readonly issuer: Did;
    readonly record: LabelRecord;
  }>,
  subjectCid: string,
): ReadonlyArray<ActiveLabel> => {
  const latest = new Map<LabelValue, { readonly issuer: Did; readonly record: LabelRecord }>();
  for (const label of [...labels].sort((left, right) => (left.rkey < right.rkey ? -1 : 1)))
    if (label.record.subject.cid === subjectCid) latest.set(label.record.val, label);
  return [...latest.values()].flatMap(({ issuer, record }) =>
    record.neg === true
      ? []
      : [
          {
            val: record.val,
            issuer,
            createdAt: record.createdAt,
            ...(record.reason === undefined ? {} : { reason: record.reason }),
            ...(record.severity === undefined ? {} : { severity: record.severity }),
            ...(record.url === undefined ? {} : { url: record.url }),
          },
        ],
  );
};

export const makePackageRegistry = (options: PackageRegistryOptions) => {
  const { repository, egress, handles } = options;
  const origin = new URL(options.origin).origin;
  const serviceDid = registryDid(origin);
  const localPrefix = `did:web:${didWebHost(origin)}:publishers:`;
  const directory = options.plcDirectory ?? plcDirectory;

  const keyFor = (identity: PublisherIdentity) =>
    Effect.gen(function* () {
      const key = yield* deriveSigningKey(
        options.secret,
        `${identity.did}#${identity.keys.length}`,
      );
      if (key.multikey !== identity.keys[0]) return yield* fail("storage");
      return key;
    });
  const serviceKey = deriveSigningKey(options.secret, `${serviceDid}#registry#1`);

  const ensureIdentity = (owner: OwnerId) =>
    Effect.gen(function* () {
      const existing = yield* repository.publisher(owner);
      if (existing !== null) return existing;
      const id = yield* Effect.sync(() => toBase32(crypto.getRandomValues(new Uint8Array(15))));
      const did = hostedPublisherDid(origin, id);
      const key = yield* deriveSigningKey(options.secret, `${did}#1`);
      return yield* repository.createPublisher({
        owner,
        did,
        keys: [key.multikey],
        customHandle: null,
      });
    });

  const writeWhileOwnerExists = <A, E, R>(owner: OwnerId, work: Effect.Effect<A, E, R>) =>
    repository.withOwnerLock(
      owner,
      Effect.gen(function* () {
        if ((yield* handles.handle(owner)) === null) return yield* fail("not-found");
        return yield* work;
      }),
    );

  const now = Clock.currentTimeMillis.pipe(Effect.map((millis) => new Date(millis).toISOString()));

  const rowsOfLiveOwners = (rows: ReadonlyArray<{ readonly owner: OwnerId | null }>) =>
    Effect.gen(function* () {
      const owners = [...new Set(rows.flatMap((row) => (row.owner === null ? [] : [row.owner])))];
      if (owners.length === 0) return () => true;
      if (handles.handles !== undefined) {
        const resolved = yield* handles.handles(owners);
        return (row: { readonly owner: OwnerId | null }) =>
          row.owner === null || resolved.has(row.owner);
      }
      const live = new Map<OwnerId, boolean>();
      for (const owner of owners) live.set(owner, (yield* handles.handle(owner)) !== null);
      return (row: { readonly owner: OwnerId | null }) =>
        row.owner === null || live.get(row.owner) === true;
    });

  const localRepo = (
    identity: PublisherIdentity | { did: Did; keys: ReadonlyArray<string> },
    viewer: OwnerId | null,
  ): RepoView => {
    const visibleTo = ensureVisible(viewer);
    const holdsEveryOrganization = !("owner" in identity);
    const visibleRows = <Row extends { visibility: PackageVisibility; owner: OwnerId | null }>(
      rows: ReadonlyArray<Row>,
    ) =>
      Effect.gen(function* () {
        const readable = rows.filter(visibleTo);
        if (!holdsEveryOrganization) return readable;
        return readable.filter(yield* rowsOfLiveOwners(readable));
      });
    const visible = <Row extends { visibility: PackageVisibility; owner: OwnerId | null }>(
      row: Row | null,
    ) =>
      row === null
        ? Effect.succeed(null)
        : Effect.map(visibleRows([row]), (kept) => kept[0] ?? null);
    const fetched = (row: StoredRecord) =>
      decodeRecord(row.bytes).pipe(
        Effect.map((value): Fetched => ({
          uri: atUri(row.did, row.collection, row.rkey),
          cid: row.cid,
          value,
          visibility: row.visibility,
        })),
        Effect.mapError(() => new PackageRegistryError({ reason: "storage" })),
      );
    return {
      did: identity.did,
      keys: identity.keys.flatMap((key) => {
        const bytes = publicKeyFromMultikey(key);
        return bytes === undefined ? [] : [bytes];
      }),
      local: "owner" in identity ? identity : null,
      record: (collection, rkey) =>
        repository.getRecord(identity.did, collection, rkey).pipe(
          Effect.flatMap(visible),
          Effect.flatMap((row) => (row === null ? Effect.succeed(null) : fetched(row))),
        ),
      list: (collection, prefix) =>
        repository
          .listRecords(identity.did, collection, prefix)
          .pipe(Effect.flatMap(visibleRows), Effect.flatMap(Effect.forEach(fetched))),
      blob: (cid) =>
        repository.getBlob(identity.did, cid.toString()).pipe(
          Effect.flatMap(visible),
          Effect.map((blob) => blob?.bytes ?? null),
        ),
      blobUrl: (cid) => getBlobUrl(origin, identity.did, cid),
      previewUrl: (cid) => previewPageUrl(origin, identity.did, cid.toString()),
      skillUrl: (versionRkey, skill) => skillBaseUrl(origin, identity.did, versionRkey, skill),
    };
  };

  const remoteRepo = (
    did: Did,
    document: DidDocument,
  ): Effect.Effect<RepoView, PackageRegistryError> =>
    Effect.gen(function* () {
      const pds = documentPds(document);
      if (pds === undefined) return yield* fail("invalid-response");
      const xrpc = (method: string, params: Record<string, string>) =>
        `${pds.replace(/\/$/u, "")}/xrpc/${method}?${new URLSearchParams(params).toString()}`;
      const remote = (record: typeof RemoteRecord.Type): Fetched => ({
        uri: record.uri,
        cid: record.cid,
        value: record.value as JsonValue,
        visibility: "public",
      });
      return {
        did,
        keys: documentKeys(document),
        local: null,
        record: (collection, rkey) =>
          fetchJson(
            egress,
            xrpc("com.atproto.repo.getRecord", { repo: did, collection, rkey }),
            RemoteRecord,
            maxRecordPage,
          ).pipe(Effect.map(Option.match({ onNone: () => null, onSome: remote }))),
        list: (collection, prefix) =>
          Effect.gen(function* () {
            const out: Array<Fetched> = [];
            let cursor: string | undefined;
            for (let page = 0; page < maxListPages; page++) {
              const listed = yield* fetchJson(
                egress,
                xrpc("com.atproto.repo.listRecords", {
                  repo: did,
                  collection,
                  limit: "100",
                  ...(cursor === undefined ? {} : { cursor }),
                }),
                RemoteList,
                maxRecordPage,
              );
              if (Option.isNone(listed)) break;
              for (const record of listed.value.records)
                if (
                  record.uri.startsWith(atUri(did, collection, "")) &&
                  rkeyOf(record.uri).startsWith(prefix)
                )
                  out.push(remote(record));
              cursor = listed.value.cursor;
              if (cursor === undefined || listed.value.records.length === 0) break;
            }
            return out;
          }),
        blob: (cid) =>
          fetchPublic(egress, getBlobUrl(pds, did, cid), maxBundleBytes).pipe(
            Effect.map(Option.getOrNull),
          ),
        blobUrl: (cid) => getBlobUrl(pds, did, cid),
        previewUrl: (cid) => previewPageUrl(pds, did, cid.toString()),
        skillUrl: (versionRkey, skill) => skillBaseUrl(pds, did, versionRkey, skill),
      } satisfies RepoView;
    });

  const isLocalDid = (did: string) => did.startsWith(localPrefix);

  const handlesOf = (identity: PublisherIdentity) =>
    Effect.map(handles.handle(identity.owner), (defaultHandle) => ({
      defaultHandle,
      all: [
        ...(identity.customHandle === null ? [] : [identity.customHandle]),
        ...(defaultHandle === null ? [] : [defaultHandle]),
      ],
    }));

  const livePublisher = (did: Did) =>
    Effect.gen(function* () {
      const identity = yield* repository.publisherByDid(did);
      if (identity === null) return null;
      const names = yield* handlesOf(identity);
      return names.defaultHandle === null ? null : { identity, all: names.all };
    });

  const document = (did: Did) =>
    Effect.gen(function* () {
      if (isLocalDid(did)) {
        const live = yield* livePublisher(did);
        if (live === null) return yield* fail("not-found");
        return {
          identity: live.identity,
          document: documentFor({ did, handles: live.all, keys: live.identity.keys, pds: origin }),
        };
      }
      return { identity: null, document: yield* resolveRemoteDocument(egress, did, directory) };
    });

  const servedDid = (handle: Handle) =>
    resolveRemoteHandle(egress, handle).pipe(
      Effect.catchTag("PackageRegistryError", (error) =>
        error.reason === "not-found" ? Effect.succeed(null) : Effect.fail(error),
      ),
    );

  const resolveHandle = (handle: string) =>
    Effect.gen(function* () {
      if (!Schema.is(Handle)(handle)) return null;
      if (handles.authoritative(handle)) {
        const owner = yield* handles.owner(handle);
        if (owner === null) return null;
        return (yield* repository.publisher(owner))?.did ?? null;
      }
      const did = yield* servedDid(handle);
      if (did === null || (isLocalDid(did) && (yield* livePublisher(did)) === null)) return null;
      const resolved = yield* document(did);
      if (!documentHandles(resolved.document).includes(handle))
        return yield* fail("handle-mismatch");
      return did;
    });

  const openRepo = (did: Did, viewer: OwnerId | null) =>
    Effect.gen(function* () {
      const resolved = yield* document(did);
      return resolved.identity === null
        ? yield* remoteRepo(did, resolved.document)
        : localRepo(resolved.identity, viewer);
    });

  const verified = <S extends Schema.Codec<{ readonly $type: string }, unknown>>(
    repo: RepoView,
    fetched: Fetched,
    schema: S,
  ) =>
    Effect.gen(function* () {
      const value = yield* Schema.decodeUnknownEffect(schema)(fetched.value).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-response" })),
      );
      const cid = yield* recordCid(fetched.value).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-response" })),
      );
      if (cid.toString() !== fetched.cid) return yield* fail("signature-invalid");
      if (!fetched.uri.startsWith(`at://${repo.did}/${value.$type}/`))
        return yield* fail("signature-invalid");
      const publisher = (value as { readonly publisher?: string }).publisher;
      if (
        value.$type !== collections.attestation &&
        publisher !== undefined &&
        publisher !== repo.did
      )
        return yield* fail("signature-invalid");
      const ok = yield* verifyRecordSignature(
        repo.keys,
        fetched.value as { readonly [key: string]: unknown },
      ).pipe(Effect.mapError(() => new PackageRegistryError({ reason: "signature-invalid" })));
      if (!ok) return yield* fail("signature-invalid");
      return value as S["Type"];
    });

  const serviceRepo = Effect.map(serviceKey, (key) => ({ did: serviceDid, keys: [key.multikey] }));

  const attestationKey = (did: string, label: string, version: string) =>
    sha256(utf8(did)).pipe(
      Effect.map((digest) => `${toBase32(digest).slice(0, 20)}:${label}:${version}`),
    );

  const attestationFor = (
    repo: RepoView,
    label: string,
    version: string,
    versionCid: string,
    viewer: OwnerId | null,
  ) =>
    Effect.gen(function* () {
      if (repo.local === null) return null;
      const service = localRepo(yield* serviceRepo, viewer);
      const row = yield* service.record(
        collections.attestation,
        yield* attestationKey(repo.did, label, version),
      );
      if (row === null) return null;
      const record = yield* verified(service, row, AttestationRecord);
      if (record.subject.cid !== versionCid || record.publisher !== repo.did)
        return yield* fail("signature-invalid");
      return { uri: row.uri, cid: row.cid, issuer: serviceDid };
    });

  const labelsOf = (repo: RepoView, label: string) =>
    Effect.gen(function* () {
      const rows = yield* repo.list(collections.label, `${label}:`);
      return yield* Effect.forEach(rows, (row) =>
        verified(repo, row, LabelRecord).pipe(
          Effect.map((record) => ({ rkey: rkeyOf(row.uri), issuer: repo.did, record })),
        ),
      );
    });

  const versionsOf = (repo: RepoView, label: string) =>
    repo.list(collections.version, `${label}:`).pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          Schema.decodeUnknownEffect(VersionRecord)(row.value).pipe(
            Effect.map((record) => ({ row, record })),
            Effect.mapError(() => new PackageRegistryError({ reason: "invalid-response" })),
          ),
        ),
      ),
      Effect.map((entries) =>
        entries.filter((entry) => rkeyOf(entry.row.uri) === `${label}:${entry.record.version}`),
      ),
    );

  const resolve = (query: ResolveQuery, reader: PackageReader | null) =>
    Effect.gen(function* () {
      const viewer = reader?.owner ?? null;
      const handle = packageScope(query.name);
      const label = packageLabel(query.name);
      const pinned = query.did !== undefined && query.integrity !== undefined;
      const handleDid = yield* resolveHandle(handle).pipe(
        Effect.catchTag("PackageRegistryError", (error) =>
          pinned && lapsedHandleFailures.has(error.reason)
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      );
      if (query.did !== undefined && handleDid !== query.did && !pinned)
        return yield* fail("identity-changed", {
          expectedDid: query.did,
          ...(handleDid === null ? {} : { actualDid: handleDid }),
        });
      const did = query.did ?? handleDid;
      if (did === null) return yield* fail("not-found");
      const repo = yield* openRepo(did, viewer);
      const packageRow = yield* repo.record(collections.package, label);
      if (packageRow === null) return yield* fail("not-found");
      yield* verified(repo, packageRow, PackageRecord);
      const versions = yield* versionsOf(repo, label);
      const labels = yield* labelsOf(repo, label);
      const yanked = (cid: string) =>
        effectiveLabels(labels, cid).some((entry) => entry.val === "yanked");
      const request = parseRequest(query.version);
      if (request === undefined) return yield* fail("not-found");
      const chosen = yield* Effect.gen(function* () {
        if (request.kind === "exact") {
          const exact = versions.find((entry) => entry.record.version === request.version);
          if (exact === undefined) return yield* fail("not-found");
          if (
            yanked(exact.row.cid) &&
            !(query.did === did && query.integrity === exact.record.integrity)
          )
            return yield* fail("yanked");
          return exact;
        }
        const matching = versions
          .flatMap((entry) => {
            const parsed = parseVersion(entry.record.version);
            return parsed !== undefined && request.matches(parsed) ? [{ entry, parsed }] : [];
          })
          .sort((left, right) => compareVersions(right.parsed, left.parsed));
        const selectable = matching.find(({ entry }) => !yanked(entry.row.cid));
        if (selectable === undefined)
          return yield* fail(matching.length > 0 ? "yanked" : "not-found");
        return selectable.entry;
      });
      if (query.integrity !== undefined && chosen.record.integrity !== query.integrity)
        return yield* fail("integrity-mismatch");
      const version = yield* verified(repo, chosen.row, VersionRecord);
      if (
        version.package.uri !== packageRow.uri ||
        version.package.cid !== packageRow.cid ||
        version.manifest.version !== version.version
      )
        return yield* fail("signature-invalid");
      const bundleCid = Cid.parse(version.bundle.ref.$link);
      if (bundleCid === undefined || bundleCid.codec !== "raw")
        return yield* fail("invalid-response");
      const bytes = yield* repo.blob(bundleCid);
      if (bytes === null) return yield* fail("not-found");
      yield* verifyBundle(bytes, bundleCid, version.integrity).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "integrity-mismatch" })),
      );
      const bundleUrl =
        chosen.row.visibility === "public"
          ? repo.blobUrl(bundleCid)
          : reader?.privateBundleUrl(did, bundleCid.toString());
      if (bundleUrl === undefined) return yield* fail("not-found");
      const assetView = (ref: BlobRef | undefined): BundleView | undefined => {
        if (ref === undefined) return undefined;
        const assetCid = Cid.parse(ref.ref.$link);
        if (assetCid === undefined || assetCid.codec !== "raw") return undefined;
        const url =
          chosen.row.visibility === "public"
            ? repo.blobUrl(assetCid)
            : reader?.privateBundleUrl(did, assetCid.toString());
        if (url === undefined) return undefined;
        return {
          cid: assetCid.toString(),
          size: ref.size,
          mimeType: ref.mimeType,
          url,
        };
      };
      const iconView = assetView(version.icon);
      const readmeView = assetView(version.readme);
      const previewView = assetView(version.preview);
      const previewCid =
        version.preview === undefined ||
        chosen.row.visibility !== "public" ||
        yanked(chosen.row.cid)
          ? undefined
          : Cid.parse(version.preview.ref.$link);
      const previewUrl =
        previewCid !== undefined && previewCid.codec === "raw"
          ? repo.previewUrl(previewCid)
          : undefined;
      const screenshotViews = (version.screenshots ?? []).flatMap(
        (item: VersionScreenshot): ReadonlyArray<ScreenshotView> => {
          const view = assetView(item.image);
          if (view === undefined) return [];
          return [
            {
              ...view,
              ...(item.alt === undefined ? {} : { alt: item.alt }),
              ...(item.aspectRatio === undefined ? {} : { aspectRatio: item.aspectRatio }),
            },
          ];
        },
      );
      const skillViews: ReadonlyArray<SkillView> | undefined =
        version.skills === undefined ||
        version.skills.length === 0 ||
        chosen.row.visibility !== "public" ||
        yanked(chosen.row.cid)
          ? undefined
          : version.skills.map((skill) => ({
              name: skill.name,
              description: skill.description,
              files: skill.files,
              url: repo.skillUrl(rkeyOf(chosen.row.uri), skill.name),
            }));
      const resolved: ResolvedVersion = {
        name: query.name,
        handle,
        did,
        version: version.version,
        uri: chosen.row.uri,
        cid: chosen.row.cid,
        integrity: version.integrity,
        bundle: {
          cid: bundleCid.toString(),
          size: bytes.length,
          mimeType: version.bundle.mimeType,
          url: bundleUrl,
        },
        ...(iconView === undefined ? {} : { icon: iconView }),
        ...(readmeView === undefined ? {} : { readme: readmeView }),
        ...(screenshotViews.length === 0 ? {} : { screenshots: screenshotViews }),
        ...(skillViews === undefined ? {} : { skills: skillViews }),
        ...(previewView === undefined ? {} : { preview: previewView }),
        ...(previewUrl === undefined ? {} : { previewUrl }),
        manifest: version.manifest,
        visibility: chosen.row.visibility,
        publishedAt: version.createdAt,
        ...(version.source === undefined ? {} : { source: version.source }),
        package: { uri: packageRow.uri, cid: packageRow.cid },
        labels: effectiveLabels(labels, chosen.row.cid),
        attestation: yield* attestationFor(repo, label, version.version, chosen.row.cid, viewer),
        identity: { handleDid, matches: handleDid === did },
        verified: { signature: true, integrity: true },
      };
      return resolved;
    });

  const viewOf = (
    repo: RepoView,
    label: string,
    handleFor: (recorded: string) => string,
  ): Effect.Effect<PackageView | null, PackageRegistryError> =>
    Effect.gen(function* () {
      const packageRow = yield* repo.record(collections.package, label);
      if (packageRow === null) return null;
      const record = yield* verified(repo, packageRow, PackageRecord);
      const handle = handleFor(record.handle);
      const labels = yield* labelsOf(repo, label);
      const versions = yield* versionsOf(repo, label);
      for (const entry of versions) {
        const version = yield* verified(repo, entry.row, VersionRecord);
        if (
          version.package.uri !== packageRow.uri ||
          version.package.cid !== packageRow.cid ||
          version.manifest.version !== version.version
        )
          return yield* fail("signature-invalid");
      }
      const sorted = versions
        .flatMap((entry) => {
          const parsed = parseVersion(entry.record.version);
          return parsed === undefined ? [] : [{ entry, parsed }];
        })
        .sort((left, right) => compareVersions(right.parsed, left.parsed));
      return {
        name: `@${handle}/${label}` as PackageName,
        handle,
        did: repo.did,
        uri: packageRow.uri,
        ...(record.description === undefined ? {} : { description: record.description }),
        visibility: packageRow.visibility,
        versions: sorted.map(({ entry }) => ({
          version: entry.record.version,
          uri: entry.row.uri,
          cid: entry.row.cid,
          integrity: entry.record.integrity,
          publishedAt: entry.record.createdAt,
          labels: effectiveLabels(labels, entry.row.cid).map((active) => active.val),
        })),
      } satisfies PackageView;
    });

  const signingRepo = (owner: OwnerId) =>
    Effect.gen(function* () {
      const identity = yield* ensureIdentity(owner);
      return { identity, key: yield* keyFor(identity) };
    });

  const prepareRecord = (input: {
    readonly did: Did;
    readonly collection: Collection;
    readonly rkey: string;
    readonly key: SigningKey;
    readonly record: { readonly [key: string]: unknown };
    readonly visibility: PackageVisibility;
    readonly owner: OwnerId;
    readonly app: AppId | null;
  }) =>
    Effect.gen(function* () {
      const signed = yield* signRecord(input.key, input.record).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-manifest" })),
      );
      if (
        input.collection === collections.version &&
        utf8(JSON.stringify(signed.value)).length > maxVersionRecordBytes
      )
        return yield* fail("version-record-too-large");
      return {
        did: input.did,
        collection: input.collection,
        rkey: input.rkey,
        cid: signed.cid.toString(),
        bytes: signed.bytes,
        visibility: input.visibility,
        owner: input.owner,
        app: input.app,
      } satisfies StoredRecord;
    });
  const put = (input: Parameters<typeof prepareRecord>[0]) =>
    Effect.flatMap(prepareRecord(input), repository.putRecord);

  const decodeStored = <A>(row: StoredRecord, schema: Schema.Codec<A, unknown>) =>
    decodeRecord(row.bytes).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() => new PackageRegistryError({ reason: "storage" })),
    );

  const holdsHandle = (owner: OwnerId, handle: string) =>
    Effect.gen(function* () {
      if (handles.authoritative(handle)) {
        if ((yield* handles.owner(handle)) !== owner) return yield* fail("forbidden");
        return;
      }
      const identity = yield* repository.publisher(owner);
      if (identity === null || identity.customHandle !== handle || !Schema.is(Handle)(handle))
        return yield* fail("forbidden");
      yield* proveDomain(identity, handle);
    });

  const proveDomain = (identity: PublisherIdentity, handle: Handle) =>
    Effect.gen(function* () {
      const served = yield* servedDid(handle).pipe(
        Effect.catchTag("PackageRegistryError", (error) =>
          error.reason === "invalid-response" ? Effect.succeed(null) : Effect.fail(error),
        ),
      );
      if (served !== identity.did)
        return yield* fail("handle-mismatch", {
          expectedDid: identity.did,
          ...(served === null ? {} : { actualDid: served }),
        });
    });

  const publisherView = (identity: PublisherIdentity) =>
    Effect.gen(function* () {
      const { defaultHandle, all } = yield* handlesOf(identity);
      if (defaultHandle === null || !Schema.is(Handle)(defaultHandle))
        return yield* fail("not-found");
      return {
        did: identity.did,
        defaultHandle,
        customHandle: identity.customHandle,
        handles: all,
        didDocumentUrl: `${origin}/publishers/${identity.did.slice(localPrefix.length)}/did.json`,
        verificationPath: handleVerificationPath,
      } satisfies PublisherIdentityView;
    });

  const publisherIdentity = (owner: OwnerId) =>
    Effect.flatMap(writeWhileOwnerExists(owner, ensureIdentity(owner)), publisherView);

  const claimHandle = (owner: OwnerId, domain: string) =>
    Effect.gen(function* () {
      const handle = domain.trim().toLowerCase().replace(/\.$/u, "");
      if (
        !Schema.is(Handle)(handle) ||
        handles.authoritative(handle) ||
        isPrivateHostname(handle) ||
        disallowedTlds.has(handle.slice(handle.lastIndexOf(".") + 1)) ||
        !Schema.is(PackageName)(`@${handle}/a`)
      )
        return yield* fail("invalid-handle");
      const identity = yield* writeWhileOwnerExists(owner, ensureIdentity(owner));
      yield* proveDomain(identity, handle);
      const updated = yield* writeWhileOwnerExists(
        owner,
        repository.setCustomHandle(owner, handle),
      );
      if (updated === null) return yield* fail("storage");
      return yield* publisherView(updated);
    });

  const clearHandle = (owner: OwnerId) =>
    Effect.gen(function* () {
      const updated = yield* writeWhileOwnerExists(
        owner,
        Effect.andThen(ensureIdentity(owner), repository.setCustomHandle(owner, null)),
      );
      if (updated === null) return yield* fail("storage");
      return yield* publisherView(updated);
    });

  const publish = (input: PublishVersionInput) =>
    Effect.gen(function* () {
      const label = packageLabel(input.name);
      if (packageScope(input.name) !== input.handle || input.manifest.name !== input.name)
        return yield* fail("forbidden");
      yield* holdsHandle(input.owner, input.handle);
      const version = input.manifest.version;
      const bundle = yield* packBundle(input.files).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-source" })),
      );
      if (bundle.bytes.length > maxBundleBytes) return yield* fail("invalid-source");
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const skills = listingSkills(
        input.files.flatMap((file) => {
          if (!file.path.startsWith("skills/")) return [];
          try {
            return [
              { path: file.path, content: decoder.decode(file.bytes), bytes: file.bytes.length },
            ];
          } catch {
            return [];
          }
        }),
      );
      if (Result.isFailure(skills))
        return yield* new PackageRegistryError({
          reason: "skill-listing-limit",
          skillLimit: skills.failure,
        });
      const skillAssets = skills.success;
      const iconAsset = yield* Effect.gen(function* () {
        if (input.icon === undefined) return undefined;
        if (
          !allowedIconMimeTypeSet.has(input.icon.mimeType) ||
          input.icon.bytes.length === 0 ||
          input.icon.bytes.length > maxIconBytes
        )
          return undefined;
        const cid = yield* cidFor("raw", input.icon.bytes);
        return { bytes: input.icon.bytes, mimeType: input.icon.mimeType, cid };
      });
      const readmeAsset = yield* Effect.gen(function* () {
        const entry = input.files.find((file) => /^readme\.md$/iu.test(file.path));
        if (entry === undefined || entry.bytes.length === 0 || entry.bytes.length > maxReadmeBytes)
          return undefined;
        const text = new TextDecoder().decode(entry.bytes);
        if (text.trim() === "") return undefined;
        const cid = yield* cidFor("raw", entry.bytes);
        return { bytes: entry.bytes, mimeType: readmeMimeType, cid };
      });
      const screenshotAssets = yield* Effect.gen(function* () {
        const declared = declaredScreenshotSpecs(input.files);
        const candidates =
          declared ??
          input.files
            .filter((file) =>
              /^(?:ui\/public\/)?screenshots\/[^/]+\.(?:png|webp|jpe?g)$/iu.test(file.path),
            )
            .toSorted((left, right) =>
              left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
            )
            .slice(0, maxScreenshots)
            .map((file) => ({ path: file.path, alt: undefined as string | undefined }));
        const results: Array<{
          readonly bytes: Uint8Array;
          readonly mimeType: ScreenshotMimeType;
          readonly cid: Cid;
          readonly alt?: string;
          readonly aspectRatio?: AspectRatio;
        }> = [];
        for (const spec of candidates) {
          const entry = input.files.find((file) => file.path === spec.path);
          if (
            entry === undefined ||
            entry.bytes.length === 0 ||
            entry.bytes.length > maxScreenshotBytes
          )
            continue;
          const mimeType = screenshotMimeForPath(entry.path);
          if (mimeType === undefined || !validImageMagic(entry.bytes, mimeType)) continue;
          const cid = yield* cidFor("raw", entry.bytes);
          const aspectRatio = imageDimensions(entry.bytes, mimeType);
          results.push({
            bytes: entry.bytes,
            mimeType,
            cid,
            ...(spec.alt === undefined ? {} : { alt: spec.alt }),
            ...(aspectRatio === undefined ? {} : { aspectRatio }),
          });
          if (results.length >= maxScreenshots) break;
        }
        return results;
      });
      const previewAsset = yield* Effect.gen(function* () {
        if (input.preview === undefined || input.preview.length === 0) return undefined;
        if (!input.preview.some((file) => file.path === "index.html")) return undefined;
        const packed = yield* packBundle(input.preview, previewFormat).pipe(Effect.option);
        if (Option.isNone(packed) || packed.value.bytes.length > maxPreviewBytes) return undefined;
        return packed.value;
      });
      const identity = yield* writeWhileOwnerExists(
        input.owner,
        Effect.gen(function* () {
          const { identity, key } = yield* signingRepo(input.owner);
          const createdAt = yield* now;
          const existingPackage = yield* repository.getRecord(
            identity.did,
            collections.package,
            label,
          );
          const packageRow =
            existingPackage ??
            (yield* prepareRecord({
              did: identity.did,
              collection: collections.package,
              rkey: label,
              key,
              visibility: input.visibility,
              owner: input.owner,
              app: input.app,
              record: {
                $type: collections.package,
                name: label,
                publisher: identity.did,
                handle: input.handle,
                ...(input.manifest.description === undefined
                  ? {}
                  : { description: input.manifest.description }),
                ...(input.manifest.license === undefined
                  ? {}
                  : { license: input.manifest.license }),
                createdAt,
              },
            }));
          if (packageRow.app !== null && packageRow.app !== input.app)
            return yield* fail("forbidden");
          if (packageRow.visibility !== input.visibility) return yield* fail("visibility-changed");
          const rkey = `${label}:${version}`;
          const existingVersion = yield* repository.getRecord(
            identity.did,
            collections.version,
            rkey,
          );
          const stored =
            existingVersion ??
            (yield* Effect.gen(function* () {
              const versionPayload = {
                $type: collections.version,
                package: {
                  uri: atUri(identity.did, collections.package, label),
                  cid: packageRow.cid,
                },
                publisher: identity.did,
                version,
                manifest: input.manifest,
                bundle: {
                  $type: "blob" as const,
                  ref: { $link: bundle.cid.toString() },
                  mimeType: bundleMimeType,
                  size: bundle.bytes.length,
                },
                ...(iconAsset === undefined
                  ? {}
                  : {
                      icon: {
                        $type: "blob" as const,
                        ref: { $link: iconAsset.cid.toString() },
                        mimeType: iconAsset.mimeType,
                        size: iconAsset.bytes.length,
                      },
                    }),
                ...(readmeAsset === undefined
                  ? {}
                  : {
                      readme: {
                        $type: "blob" as const,
                        ref: { $link: readmeAsset.cid.toString() },
                        mimeType: readmeAsset.mimeType,
                        size: readmeAsset.bytes.length,
                      },
                    }),
                ...(screenshotAssets.length === 0
                  ? {}
                  : {
                      screenshots: screenshotAssets.map((shot) => ({
                        image: {
                          $type: "blob" as const,
                          ref: { $link: shot.cid.toString() },
                          mimeType: shot.mimeType,
                          size: shot.bytes.length,
                        },
                        ...(shot.alt === undefined ? {} : { alt: shot.alt }),
                        ...(shot.aspectRatio === undefined
                          ? {}
                          : { aspectRatio: shot.aspectRatio }),
                      })),
                    }),
                ...(skillAssets.length === 0 ? {} : { skills: skillAssets }),
                ...(previewAsset === undefined
                  ? {}
                  : {
                      preview: {
                        $type: "blob" as const,
                        ref: { $link: previewAsset.cid.toString() },
                        mimeType: previewMimeType,
                        size: previewAsset.bytes.length,
                      },
                    }),
                integrity: bundle.integrity,
                ...(input.commit === undefined ? {} : { source: { commit: input.commit } }),
                createdAt,
              };
              const validatedVersion = Schema.decodeUnknownOption(VersionRecord)({
                ...versionPayload,
                sig: { $bytes: "AA" },
              });
              if (Option.isNone(validatedVersion)) return yield* fail("invalid-source");
              const prepared = yield* prepareRecord({
                did: identity.did,
                collection: collections.version,
                rkey,
                key,
                visibility: input.visibility,
                owner: input.owner,
                app: null,
                record: versionPayload,
              });
              if (existingPackage === null) yield* repository.putRecord(packageRow);
              yield* repository.putBlob({
                did: identity.did,
                cid: bundle.cid.toString(),
                bytes: bundle.bytes,
                mimeType: bundleMimeType,
                visibility: input.visibility,
                owner: input.owner,
              });
              if (iconAsset !== undefined) {
                yield* repository.putBlob({
                  did: identity.did,
                  cid: iconAsset.cid.toString(),
                  bytes: iconAsset.bytes,
                  mimeType: iconAsset.mimeType,
                  visibility: input.visibility,
                  owner: input.owner,
                });
              }
              if (readmeAsset !== undefined) {
                yield* repository.putBlob({
                  did: identity.did,
                  cid: readmeAsset.cid.toString(),
                  bytes: readmeAsset.bytes,
                  mimeType: readmeAsset.mimeType,
                  visibility: input.visibility,
                  owner: input.owner,
                });
              }
              if (previewAsset !== undefined) {
                yield* repository.putBlob({
                  did: identity.did,
                  cid: previewAsset.cid.toString(),
                  bytes: previewAsset.bytes,
                  mimeType: previewMimeType,
                  visibility: input.visibility,
                  owner: input.owner,
                });
              }
              for (const shot of screenshotAssets) {
                yield* repository.putBlob({
                  did: identity.did,
                  cid: shot.cid.toString(),
                  bytes: shot.bytes,
                  mimeType: shot.mimeType,
                  visibility: input.visibility,
                  owner: input.owner,
                });
              }
              const written = yield* repository.putRecord(prepared);
              return written.record;
            }));
          const kept = yield* decodeStored(stored, VersionRecord);
          if (kept.integrity !== bundle.integrity) return yield* fail("version-exists");
          yield* put({
            did: serviceDid,
            collection: collections.attestation,
            rkey: yield* attestationKey(identity.did, label, version),
            key: yield* serviceKey,
            visibility: stored.visibility,
            owner: input.owner,
            app: null,
            record: {
              $type: collections.attestation,
              subject: { uri: atUri(identity.did, collections.version, rkey), cid: stored.cid },
              publisher: identity.did,
              handle: input.handle,
              integrity: bundle.integrity,
              provenance: {
                kind: "executor-hosted",
                ...(kept.source === undefined ? {} : { sourceCommit: kept.source.commit }),
              },
              createdAt: kept.createdAt,
            },
          });
          return identity;
        }),
      );
      return yield* resolve(
        { name: input.name, version, did: identity.did, integrity: bundle.integrity as Integrity },
        { owner: input.owner, privateBundleUrl: input.privateBundleUrl },
      );
    });

  const label = (reader: PackageReader, handle: string, input: LabelPayload) =>
    Effect.gen(function* () {
      const owner = reader.owner;
      if (packageScope(input.package) !== handle) return yield* fail("forbidden");
      yield* holdsHandle(owner, handle);
      const labelled = yield* writeWhileOwnerExists(
        owner,
        Effect.gen(function* () {
          const identity = yield* repository.publisher(owner);
          if (identity === null) return yield* fail("not-found");
          const key = yield* keyFor(identity);
          const name = packageLabel(input.package);
          const target = yield* repository.getRecord(
            identity.did,
            collections.version,
            `${name}:${input.version}`,
          );
          if (target === null) return yield* fail("not-found");
          const subject = yield* decodeStored(target, VersionRecord);
          const createdAt = yield* now;
          const prefix = `${name}:${input.version}:`;
          let sequence = (yield* repository.listRecords(identity.did, collections.label, prefix))
            .length;
          for (;;) {
            const written = yield* put({
              did: identity.did,
              collection: collections.label,
              rkey: `${prefix}${String(sequence).padStart(6, "0")}`,
              key,
              visibility: target.visibility,
              owner,
              app: null,
              record: {
                $type: collections.label,
                subject: {
                  uri: atUri(identity.did, collections.version, target.rkey),
                  cid: target.cid,
                },
                val: input.label,
                ...(input.negate === true ? { neg: true } : {}),
                ...(input.reason === undefined ? {} : { reason: input.reason }),
                ...(input.severity === undefined ? {} : { severity: input.severity }),
                ...(input.url === undefined ? {} : { url: input.url }),
                createdAt,
              },
            });
            if (written.created) break;
            sequence++;
          }
          return { did: identity.did, integrity: subject.integrity };
        }),
      );
      return yield* resolve(
        {
          name: input.package,
          version: input.version,
          did: labelled.did,
          integrity: labelled.integrity,
        },
        reader,
      );
    });

  const packageApp = (owner: OwnerId, name: PackageName) =>
    Effect.gen(function* () {
      const identity = yield* repository.publisher(owner);
      if (identity === null) return null;
      const row = yield* repository.getRecord(
        identity.did,
        collections.package,
        packageLabel(name),
      );
      return row?.app ?? null;
    });

  const packageView = (name: PackageName, viewer: OwnerId | null) =>
    Effect.gen(function* () {
      const handle = packageScope(name);
      const did = yield* resolveHandle(handle);
      if (did === null) return yield* fail("not-found");
      const view = yield* viewOf(yield* openRepo(did, viewer), packageLabel(name), () => handle);
      if (view === null) return yield* fail("not-found");
      return view;
    });

  const owned = (owner: OwnerId) =>
    Effect.gen(function* () {
      const identity = yield* repository.publisher(owner);
      if (identity === null) return [];
      const { defaultHandle, all } = yield* handlesOf(identity);
      if (defaultHandle === null) return [];
      const repo = localRepo(identity, owner);
      const rows = yield* repo.list(collections.package, "");
      const views = yield* Effect.forEach(rows, (row) =>
        viewOf(repo, rkeyOf(row.uri), (recorded) =>
          all.includes(recorded) ? recorded : defaultHandle,
        ),
      );
      return views.flatMap((view) => (view === null ? [] : [view]));
    });

  const explore = (name?: string) =>
    Effect.gen(function* () {
      const [publishers, packageRows, versionRows, labelRows] = yield* Effect.all(
        [
          repository.listPublishers(),
          repository.listPublicRecords(collections.package),
          repository.listPublicRecords(collections.version),
          repository.listPublicRecords(collections.label),
        ],
        { concurrency: 4 },
      );
      const owners = [...new Set(publishers.map((entry) => entry.owner))];
      const defaultHandles = new Map<OwnerId, string>();
      if (handles.handles !== undefined) {
        for (const [owner, scope] of yield* handles.handles(owners))
          defaultHandles.set(owner, scope);
      } else {
        for (const owner of owners) {
          const scope = yield* handles.handle(owner);
          if (scope !== null) defaultHandles.set(owner, scope);
        }
      }
      const publisherByDid = new Map<
        Did,
        { readonly identity: PublisherIdentity; readonly defaultHandle: string }
      >();
      for (const entry of publishers) {
        const defaultHandle = defaultHandles.get(entry.owner);
        if (defaultHandle !== undefined)
          publisherByDid.set(entry.did, { identity: entry, defaultHandle });
      }
      const versionsByPackage = new Map<
        string,
        Array<{ readonly row: StoredRecord; readonly record: VersionRecord }>
      >();
      for (const row of versionRows) {
        if (!publisherByDid.has(row.did)) continue;
        const decoded = yield* decodeStored(row, VersionRecord).pipe(
          Effect.map(Option.some),
          Effect.catch(() => Effect.succeed(Option.none<VersionRecord>())),
        );
        if (Option.isNone(decoded)) continue;
        const record = decoded.value;
        const sep = row.rkey.indexOf(":");
        if (sep <= 0) continue;
        const label = row.rkey.slice(0, sep);
        if (row.rkey !== `${label}:${record.version}`) continue;
        const key = `${row.did}\u0000${label}`;
        const list = versionsByPackage.get(key) ?? [];
        list.push({ row, record });
        versionsByPackage.set(key, list);
      }
      const labelsByPackage = new Map<
        string,
        Array<{ readonly rkey: string; readonly issuer: Did; readonly record: LabelRecord }>
      >();
      for (const row of labelRows) {
        if (!publisherByDid.has(row.did)) continue;
        const decoded = yield* decodeStored(row, LabelRecord).pipe(
          Effect.map(Option.some),
          Effect.catch(() => Effect.succeed(Option.none<LabelRecord>())),
        );
        if (Option.isNone(decoded)) continue;
        const sep = row.rkey.indexOf(":");
        if (sep <= 0) continue;
        const label = row.rkey.slice(0, sep);
        const key = `${row.did}\u0000${label}`;
        const list = labelsByPackage.get(key) ?? [];
        list.push({ rkey: row.rkey, issuer: row.did, record: decoded.value });
        labelsByPackage.set(key, list);
      }
      const normalizedName =
        name === undefined
          ? undefined
          : name.trim().toLowerCase().startsWith("@")
            ? name.trim().toLowerCase()
            : `@${name.trim().toLowerCase()}`;
      const lookupSet =
        normalizedName === undefined
          ? undefined
          : Schema.is(PackageName)(normalizedName)
            ? new Set(registryListingLookupNames(normalizedName))
            : new Set<PackageName>();
      const items: Array<ExploreListing> = [];
      for (const row of packageRows) {
        const pub = publisherByDid.get(row.did);
        if (pub === undefined) continue;
        const decoded = yield* decodeStored(row, PackageRecord).pipe(
          Effect.map(Option.some),
          Effect.catch(() => Effect.succeed(Option.none<PackageRecord>())),
        );
        if (Option.isNone(decoded)) continue;
        const pkg = decoded.value;
        const label = row.rkey;
        const key = `${row.did}\u0000${label}`;
        const versions = versionsByPackage.get(key);
        if (versions === undefined || versions.length === 0) continue;
        const labels = labelsByPackage.get(key) ?? [];
        const latest = versions
          .flatMap((entry) => {
            const parsed = parseVersion(entry.record.version);
            if (parsed === undefined) return [];
            const active = effectiveLabels(labels, entry.row.cid);
            if (active.some((l) => l.val === "yanked")) return [];
            return [{ entry, parsed }];
          })
          .sort((left, right) => compareVersions(right.parsed, left.parsed))[0]?.entry;
        if (latest === undefined) continue;
        const allHandles = [
          ...(pub.identity.customHandle === null ? [] : [pub.identity.customHandle]),
          pub.defaultHandle,
        ];
        const chosenHandle = allHandles.includes(pkg.handle)
          ? pkg.handle
          : (pub.identity.customHandle ?? pub.defaultHandle);
        if (!Schema.is(Handle)(chosenHandle)) continue;
        const fullName = `@${chosenHandle}/${label}`;
        if (!Schema.is(PackageName)(fullName)) continue;
        if (lookupSet !== undefined) {
          const aliases = allHandles.map((h) => `@${h}/${label}`);
          if (!aliases.some((alias) => lookupSet.has(alias as PackageName))) continue;
        }
        const blobViewOf = (ref: BlobRef | undefined): BundleView | undefined => {
          if (ref === undefined) return undefined;
          const parsedCid = Cid.parse(ref.ref.$link);
          if (parsedCid === undefined || parsedCid.codec !== "raw") return undefined;
          return {
            cid: parsedCid.toString(),
            size: ref.size,
            mimeType: ref.mimeType,
            url: getBlobUrl(origin, row.did, parsedCid),
          };
        };
        const icon = blobViewOf(latest.record.icon);
        const readme = blobViewOf(latest.record.readme);
        const screenshots = (latest.record.screenshots ?? []).flatMap(
          (item: VersionScreenshot): ReadonlyArray<ScreenshotView> => {
            const view = blobViewOf(item.image);
            if (view === undefined) return [];
            return [
              {
                ...view,
                ...(item.alt === undefined ? {} : { alt: item.alt }),
                ...(item.aspectRatio === undefined ? {} : { aspectRatio: item.aspectRatio }),
              },
            ];
          },
        );
        const previewCid =
          latest.record.preview === undefined
            ? undefined
            : Cid.parse(latest.record.preview.ref.$link);
        const bundleCid = Cid.parse(latest.record.bundle.ref.$link);
        const skills: ReadonlyArray<SkillView> | undefined =
          bundleCid === undefined ||
          bundleCid.codec !== "raw" ||
          latest.record.skills === undefined ||
          latest.record.skills.length === 0
            ? undefined
            : latest.record.skills.map((skill) => ({
                name: skill.name,
                description: skill.description,
                files: skill.files,
                url: skillBaseUrl(origin, row.did, latest.row.rkey, skill.name),
              }));
        const title = latest.record.manifest.executor?.title;
        items.push({
          name: fullName,
          handle: chosenHandle,
          did: row.did,
          version: latest.record.version,
          cid: latest.row.cid,
          integrity: latest.record.integrity,
          ...(title === undefined ? {} : { title }),
          description: latest.record.manifest.description ?? pkg.description ?? "",
          publishedAt: latest.record.createdAt,
          ...(latest.record.source === undefined ? {} : { commit: latest.record.source.commit }),
          ...(icon === undefined ? {} : { icon }),
          ...(readme === undefined ? {} : { readme }),
          ...(screenshots.length === 0 ? {} : { screenshots }),
          ...(skills === undefined ? {} : { skills }),
          ...(previewCid === undefined || previewCid.codec !== "raw"
            ? {}
            : { previewUrl: previewPageUrl(origin, row.did, previewCid.toString()) }),
        });
      }
      return items.sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
    });

  const blobWithMeta = (did: Did, cid: string, viewer: OwnerId | null) =>
    Effect.gen(function* () {
      const parsed = Cid.parse(cid);
      if (parsed === undefined || !isLocalDid(did)) return yield* fail("not-found");
      const live = yield* livePublisher(did);
      if (live === null) return yield* fail("not-found");
      const stored = yield* repository.getBlob(did, parsed.toString());
      if (stored === null || !ensureVisible(viewer)(stored)) return yield* fail("not-found");
      return { bytes: stored.bytes, mimeType: stored.mimeType ?? null };
    });

  const previewFile = (did: Did, cid: string, path: string) =>
    Effect.gen(function* () {
      const parsed = Cid.parse(cid);
      if (parsed === undefined || parsed.codec !== "raw" || !isLocalDid(did))
        return yield* fail("not-found");
      const live = yield* livePublisher(did);
      if (live === null) return yield* fail("not-found");
      const repo = localRepo(live.identity, null);
      const versions = yield* repo.list(collections.version, "");
      const showing = versions.flatMap((row) => {
        const record = Schema.decodeUnknownOption(VersionRecord)(row.value);
        return Option.isSome(record) &&
          row.visibility === "public" &&
          record.value.preview?.ref.$link === parsed.toString()
          ? [row]
          : [];
      });
      if (showing.length === 0) return yield* fail("not-found");
      const labels = yield* repo.list(collections.label, "");
      const decodedLabels = labels.flatMap((row) =>
        Option.match(Schema.decodeUnknownOption(LabelRecord)(row.value), {
          onNone: () => [],
          onSome: (record) => [{ rkey: rkeyOf(row.uri), issuer: did, record }],
        }),
      );
      const withdrawn = showing.every((row) =>
        effectiveLabels(decodedLabels, row.cid).some((active) => active.val === "yanked"),
      );
      if (withdrawn) return yield* fail("not-found");
      const bytes = yield* repo.blob(parsed);
      if (bytes === null) return yield* fail("not-found");
      const actual = yield* cidFor("raw", bytes);
      if (!actual.equals(parsed)) return yield* fail("integrity-mismatch");
      const files = yield* unpackBundle(bytes, previewFormat).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-response" })),
      );
      const file = files.find((entry) => entry.path === path);
      if (file === undefined) return yield* fail("not-found");
      return file.bytes;
    });

  const skillFile = (
    did: Did,
    versionRkey: string,
    skillName: string,
    path: string,
    options?: { readonly ifNoneMatch?: string },
  ) =>
    Effect.gen(function* () {
      if (
        !isLocalDid(did) ||
        !Schema.is(RecordKey)(versionRkey) ||
        !isListingSkillName(skillName) ||
        !Schema.is(SourceFilePath)(path)
      )
        return yield* fail("not-found");
      const live = yield* livePublisher(did);
      if (live === null) return yield* fail("not-found");
      const repo = localRepo(live.identity, null);
      const row = yield* repo.record(collections.version, versionRkey);
      if (row === null || row.visibility !== "public") return yield* fail("not-found");
      const record = Schema.decodeUnknownOption(VersionRecord)(row.value);
      if (
        Option.isNone(record) ||
        !(record.value.skills ?? []).some(
          (skill) => skill.name === skillName && skill.files.includes(path),
        )
      )
        return yield* fail("not-found");
      const labels = yield* repo.list(collections.label, `${versionRkey}:`);
      const decodedLabels = labels.flatMap((labelRow) =>
        Option.match(Schema.decodeUnknownOption(LabelRecord)(labelRow.value), {
          onNone: () => [],
          onSome: (labelRecord) => [
            { rkey: rkeyOf(labelRow.uri), issuer: did, record: labelRecord },
          ],
        }),
      );
      if (effectiveLabels(decodedLabels, row.cid).some((active) => active.val === "yanked"))
        return yield* fail("not-found");
      const etag = `W/"${row.cid}"`;
      if (
        options?.ifNoneMatch !== undefined &&
        options.ifNoneMatch
          .split(",")
          .some((token) => token.trim() === etag || token.trim() === "*")
      )
        return { _tag: "not-modified" as const, etag };
      const bundleCid = Cid.parse(record.value.bundle.ref.$link);
      if (bundleCid === undefined || bundleCid.codec !== "raw") return yield* fail("not-found");
      const bytes = yield* repo.blob(bundleCid);
      if (bytes === null) return yield* fail("not-found");
      const actual = yield* cidFor("raw", bytes);
      if (!actual.equals(bundleCid)) return yield* fail("integrity-mismatch");
      const file = yield* readBundleFile(bytes, `skills/${skillName}/${path}`).pipe(
        Effect.mapError(() => new PackageRegistryError({ reason: "invalid-response" })),
      );
      if (file === undefined) return yield* fail("not-found");
      return { _tag: "ok" as const, etag, bytes: file };
    });

  const bundle = (did: Did, cid: string, viewer: OwnerId | null) =>
    blobWithMeta(did, cid, viewer).pipe(Effect.map((found) => found.bytes));

  const localRepoFor = (repo: string) =>
    Effect.gen(function* () {
      if (repo === serviceDid) return localRepo(yield* serviceRepo, null);
      const did = Schema.is(Did)(repo) ? repo : yield* resolveHandle(repo.toLowerCase());
      if (did === null || !isLocalDid(did)) return null;
      const live = yield* livePublisher(did);
      return live === null ? null : localRepo(live.identity, null);
    });

  const describe = (repo: string) =>
    Effect.gen(function* () {
      const view = yield* localRepoFor(repo);
      if (view === null || view.local === null) return null;
      const resolved = yield* document(view.did);
      const handle = documentHandles(resolved.document).find(handles.authoritative) ?? null;
      const present = yield* Effect.filter(Object.values(collections), (collection) =>
        view.list(collection, "").pipe(Effect.map((rows) => rows.length > 0)),
      );
      return {
        handle: handle ?? view.did,
        did: view.did,
        didDoc: resolved.document,
        collections: present,
        handleIsCorrect: handle !== null,
      };
    });

  const packageOwner = (name: PackageName) =>
    Effect.gen(function* () {
      const handle = packageScope(name);
      const did = yield* resolveHandle(handle);
      if (did === null || !isLocalDid(did)) return null;
      const live = yield* livePublisher(did);
      if (live === null) return null;
      const row = yield* repository.getRecord(did, collections.package, packageLabel(name));
      if (row === null) return null;
      return { owner: live.identity.owner, app: row.app };
    });

  return {
    origin,
    did: serviceDid,
    publish,
    label,
    packageApp,
    packageOwner,
    resolve,
    packageView,
    explore,
    owned,
    bundle,
    previewFile,
    skillFile,
    resolveHandle,
    publisherIdentity,
    claimHandle,
    clearHandle,
    removeOwner: (owner: OwnerId) => repository.withOwnerLock(owner, repository.removeOwner(owner)),
    authoritativeHandle: (handle: string) =>
      handles.authoritative(handle) ? resolveHandle(handle) : Effect.succeed(null),
    xrpc: {
      getRecord: (repo: string, collection: Collection, rkey: string) =>
        localRepoFor(repo).pipe(
          Effect.flatMap((view) =>
            view === null ? Effect.succeed(null) : view.record(collection, rkey),
          ),
          Effect.map((row) =>
            row === null ? null : { uri: row.uri, cid: row.cid, value: row.value },
          ),
        ),
      listRecords: (
        repo: string,
        collection: Collection,
        limit: number,
        cursor: string | undefined,
      ) =>
        localRepoFor(repo).pipe(
          Effect.flatMap((view) =>
            view === null ? Effect.succeed(null) : view.list(collection, ""),
          ),
          Effect.map((rows) => {
            if (rows === null) return null;
            const remaining = rows.filter(
              (row) => cursor === undefined || rkeyOf(row.uri) > cursor,
            );
            const records: Array<{
              readonly uri: string;
              readonly cid: string;
              readonly value: JsonValue;
            }> = [];
            let bytes = 64;
            for (const row of remaining) {
              if (records.length >= limit) break;
              const item = { uri: row.uri, cid: row.cid, value: row.value };
              const itemBytes = utf8(JSON.stringify(item)).length + 1;
              if (records.length > 0 && bytes + itemBytes > recordPageBudget) break;
              records.push(item);
              bytes += itemBytes;
            }
            const last = records.at(-1);
            const hasMore = records.length < remaining.length;
            return {
              records,
              ...(last === undefined || !hasMore ? {} : { cursor: rkeyOf(last.uri) }),
            };
          }),
        ),
      getBlob: (did: Did, cid: string) =>
        blobWithMeta(did, cid, null).pipe(
          Effect.map(Option.some),
          Effect.catchTag("PackageRegistryError", (error) =>
            error.reason === "not-found"
              ? Effect.succeed(
                  Option.none<{ readonly bytes: Uint8Array; readonly mimeType: string | null }>(),
                )
              : Effect.fail(error),
          ),
        ),
      describeRepo: describe,
    },
    publisherDocument: (id: string) =>
      Effect.gen(function* () {
        const did = hostedPublisherDid(origin, id);
        const resolved = yield* document(did);
        return resolved.document;
      }),
    serviceDocument: Effect.map(serviceKey, (key) =>
      documentFor({ did: serviceDid, handles: [], keys: [key.multikey], pds: origin }),
    ),
  };
};

export type PackageRegistry = ReturnType<typeof makePackageRegistry>;
