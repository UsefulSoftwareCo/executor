import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect } from "effect";
import { ErasureStoreFailed, type StoredFile } from "../contracts/app-erasure.ts";
import { eraseBrake } from "../implementation/erase-brake.ts";
import { hostRestorePointKey } from "../implementation/held-host-data.ts";
import { readR2Object } from "../implementation/r2-read.ts";
import { HeldAppData } from "./held-app-data.ts";

export type BucketClient = Effect.Success<ReturnType<typeof Cloudflare.R2.ReadWriteBucket>>;

export const from =
  (store: ErasureStoreFailed["store"]) =>
  <A, E>(work: Effect.Effect<A, E, RuntimeContext>) =>
    work.pipe(
      Effect.provide(RuntimeContext.phantom),
      Effect.tapCause((cause) => Effect.logError("App erasure store failed", cause)),
      Effect.mapError(() => new ErasureStoreFailed({ store })),
    );

export const fileStore = (bucket: BucketClient) => ({
  list: (folder: string) =>
    Effect.gen(function* () {
      const files: Array<StoredFile> = [];
      let cursor: string | undefined;
      do {
        const page = yield* bucket
          .list({ prefix: `${folder}/`, ...(cursor === undefined ? {} : { cursor }) })
          .pipe(readR2Object);
        files.push(
          ...page.objects.map(({ key, size, etag }) => ({ key, bytes: size, checksum: etag })),
        );
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return files;
    }).pipe(from("files")),
});

export const heldTexts = (held: BucketClient) => ({
  ...fileStore(held),
  read: (key: string) =>
    Effect.gen(function* () {
      const object = yield* held.get(key);
      return object === null ? null : yield* object.text();
    }).pipe(from("records")),
  write: (key: string, text: string) => held.put(key, text).pipe(Effect.asVoid, from("records")),
});

export const cloudEraseBrake = Cloudflare.R2.ReadWriteBucket(HeldAppData).pipe(
  Effect.map((held) => {
    const texts = heldTexts(held);
    return {
      ...eraseBrake(texts),
      hasKeptHost: (app: string) =>
        Effect.map(texts.read(hostRestorePointKey(app)), (point) => point !== null),
    };
  }),
  Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
);
