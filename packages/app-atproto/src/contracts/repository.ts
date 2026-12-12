import type { Effect } from "effect";
import type { AppId, OwnerId } from "@executor-js/sdk/core";
import type { Collection, Did } from "./lexicons.ts";
import type { PackageRegistryError, PackageVisibility } from "./registry.ts";

/**
 * An organization's permanent publishing identity. Keys are Multikey strings, current first.
 * `customHandle` is the domain the organization last proved serves its DID; resolution still
 * checks the domain live, so this only lists it in the DID document.
 */
export interface PublisherIdentity {
  readonly owner: OwnerId;
  readonly did: Did;
  readonly keys: ReadonlyArray<string>;
  readonly customHandle: string | null;
}

/**
 * One stored record: its signed DAG-CBOR bytes and CID, and who may read it. `app` is the app whose
 * source a package record was first published from, which alone may publish and label it; other
 * records hold null.
 */
export interface StoredRecord {
  readonly did: Did;
  readonly collection: Collection;
  readonly rkey: string;
  readonly cid: string;
  readonly bytes: Uint8Array;
  readonly visibility: PackageVisibility;
  readonly owner: OwnerId | null;
  readonly app: AppId | null;
}

export interface StoredBlob {
  readonly did: Did;
  readonly cid: string;
  readonly bytes: Uint8Array;
  readonly mimeType?: string | null;
  readonly visibility: PackageVisibility;
  readonly owner: OwnerId | null;
}

/**
 * The hosted PDS's persistence. Records and blobs are written once: `putRecord` keeps an existing
 * record under the same key and returns it, so callers compare CIDs to enforce immutability.
 */
export interface PackageRepository {
  readonly publisher: (
    owner: OwnerId,
  ) => Effect.Effect<PublisherIdentity | null, PackageRegistryError>;
  readonly publisherByDid: (
    did: Did,
  ) => Effect.Effect<PublisherIdentity | null, PackageRegistryError>;
  readonly createPublisher: (
    identity: PublisherIdentity,
  ) => Effect.Effect<PublisherIdentity, PackageRegistryError>;
  /**
   * Sets or clears an organization's custom handle. Setting it takes the handle from any other
   * organization that held it, in one transaction: the caller has just proved the domain now
   * serves its DID.
   */
  readonly setCustomHandle: (
    owner: OwnerId,
    handle: string | null,
  ) => Effect.Effect<PublisherIdentity | null, PackageRegistryError>;
  readonly putRecord: (
    record: StoredRecord,
  ) => Effect.Effect<
    { readonly created: boolean; readonly record: StoredRecord },
    PackageRegistryError
  >;
  readonly getRecord: (
    did: Did,
    collection: Collection,
    rkey: string,
  ) => Effect.Effect<StoredRecord | null, PackageRegistryError>;
  readonly listRecords: (
    did: Did,
    collection: Collection,
    rkeyPrefix?: string,
  ) => Effect.Effect<ReadonlyArray<StoredRecord>, PackageRegistryError>;
  readonly listPublicRecords: (
    collection: Collection,
  ) => Effect.Effect<ReadonlyArray<StoredRecord>, PackageRegistryError>;
  readonly listPublishers: () => Effect.Effect<
    ReadonlyArray<PublisherIdentity>,
    PackageRegistryError
  >;
  readonly putBlob: (blob: StoredBlob) => Effect.Effect<void, PackageRegistryError>;
  readonly getBlob: (
    did: Did,
    cid: string,
  ) => Effect.Effect<StoredBlob | null, PackageRegistryError>;
  /** Deletes an owner's publisher identity and every record and blob it owns. */
  readonly removeOwner: (owner: OwnerId) => Effect.Effect<void, PackageRegistryError>;
  /**
   * Runs `work` as the only write to one owner's publisher, records and blobs, so a write and the
   * removal of that owner never interleave. Not reentrant: `work` must not take the same owner's
   * lock again.
   */
  readonly withOwnerLock: <A, E, R>(
    owner: OwnerId,
    work: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | PackageRegistryError, R>;
}
