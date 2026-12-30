import { makePackageRegistry, PackageRegistryError } from "@executor-js/app-atproto";
import { makeSqlPackageRepository } from "@executor-js/app-atproto/sql";
import { publishingDomain } from "@executor-js/sdk/core";
import type { HostEgress } from "@executor-js/utils/url-policy";
import { Effect, type Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import { organizationPublishers } from "../implementation/publishers.ts";
import { cloudEgress } from "./executor.ts";
import { cloudEncryptionKey } from "./secrets.ts";
import { cloudApiOrigin } from "./stage.ts";

const storage = () => new PackageRegistryError({ reason: "storage" });

export const buildCloudPackageRegistry = (options: {
  readonly origin: string;
  readonly secret: Redacted.Redacted<string>;
  readonly egress: HostEgress;
}) =>
  Effect.gen(function* () {
    const repository = yield* makeSqlPackageRepository;
    const publishers = yield* organizationPublishers;
    return makePackageRegistry({
      origin: options.origin,
      repository,
      secret: options.secret,
      egress: options.egress,
      handles: {
        authoritative: (handle) => handle.endsWith(`.${publishingDomain}`),
        owner: (handle) => publishers.owner(handle).pipe(Effect.mapError(storage)),
        handle: (owner) =>
          publishers.scopes([owner]).pipe(
            Effect.map((scopes) => scopes.get(owner) ?? null),
            Effect.mapError(storage),
          ),
        handles: (owners) => publishers.scopes(owners).pipe(Effect.mapError(storage)),
      },
    });
  });

export const cloudPackageRegistry = Effect.fn(function* (
  withDatabase: <A, E>(
    work: Effect.Effect<A, E, SqlClient.SqlClient>,
  ) => Effect.Effect<A, E | PackageRegistryError>,
) {
  const encryptionKey = yield* cloudEncryptionKey.pipe(Effect.orDie);
  const origin = yield* cloudApiOrigin.pipe(Effect.orDie);
  const egress = yield* cloudEgress;
  return withDatabase(
    Effect.flatMap(encryptionKey, (secret) =>
      buildCloudPackageRegistry({ origin, secret, egress }),
    ),
  );
});
