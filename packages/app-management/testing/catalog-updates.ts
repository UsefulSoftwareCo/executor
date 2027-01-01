import { Clock, Effect, Option } from "effect";
import { AppId } from "@executor-js/sdk/core";
import {
  catalogUpdateWaitMs,
  type CatalogUpdatesControl,
} from "../src/contracts/catalog-updates.ts";
import {
  deskFiles,
  deskPackage,
  withCatalogFollowHost,
  type CatalogFollowTestHost,
  type DeskSource,
} from "./catalog-follow.ts";

export { deskFiles, owner, type DeskSource } from "./catalog-follow.ts";

const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", text(value))).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const newKey = Effect.promise(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return {
    shared: base64(await crypto.subtle.exportKey("spki", pair.publicKey)),
    sign: async (value: string) =>
      base64(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, text(value))),
  };
});

export interface Published {
  readonly release: DeskSource;
  readonly from: ReadonlyArray<DeskSource>;
  readonly holds?: ReadonlyArray<DeskSource>;
  readonly releasedAgo?: number;
  readonly signedAgo?: number;
  readonly validFor?: number;
}

export const day = catalogUpdateWaitMs;

const make = (host: CatalogFollowTestHost) =>
  Effect.gen(function* () {
    yield* host.journal;
    const key = yield* newKey;
    const stranger = yield* newKey;
    const files = { list: "", updates: "", source: "" };
    let control: string | undefined;
    let readable = true;
    let onControl: Effect.Effect<unknown, unknown> = Effect.void;
    const publish = (published: Published, signer: "catalog" | "stranger" | "nobody" = "catalog") =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const source = deskFiles(published.release);
        files.source = JSON.stringify({ package: deskPackage, files: source });
        files.updates = JSON.stringify({
          version: 1,
          package: deskPackage,
          digest: yield* host.digest(source),
          releasedAt: now - (published.releasedAgo ?? 2 * day),
          follows: yield* Effect.forEach(published.from, (each) => host.digest(deskFiles(each))),
          holds: yield* Effect.forEach(published.holds ?? [], (each) =>
            host.digest(deskFiles(each)),
          ),
        });
        const signedAt = now - (published.signedAgo ?? 0);
        const signed = JSON.stringify({
          purpose: "executor-catalog-updates",
          version: 1,
          signedAt,
          expiresAt: signedAt + (published.validFor ?? 7 * day),
          apps: { desk: yield* sha256(files.updates) },
        });
        files.list =
          signer === "nobody"
            ? signed
            : JSON.stringify({
                signed,
                signature: yield* Effect.promise(() =>
                  (signer === "catalog" ? key : stranger).sign(signed),
                ),
              });
      });
    return {
      ...host,
      files,
      publish,
      control: (next: Partial<CatalogUpdatesControl> | undefined) =>
        Effect.sync(() => {
          control =
            next === undefined
              ? undefined
              : JSON.stringify({
                  step: "test",
                  mode: "apply",
                  ...(next.organizations === undefined && next.apps === undefined
                    ? { percent: 100 }
                    : {}),
                  most: 100,
                  failures: 3,
                  pace: 100,
                  ...next,
                });
        }),
      controlText: (next: string) => Effect.sync(() => void (control = next)),
      controlReadable: (next: boolean) => Effect.sync(() => void (readable = next)),
      whenControlIsRead: (work: Effect.Effect<unknown, unknown>) =>
        Effect.sync(() => void (onControl = work)),
      tick: host.tick({
        keys: [key.shared],
        feed: {
          list: Effect.sync(() => files.list),
          updates: () => Effect.sync(() => files.updates),
          source: () => Effect.sync(() => files.source),
        },
        control: Effect.suspend(() =>
          onControl.pipe(
            Effect.andThen(
              Effect.suspend(() =>
                readable
                  ? Effect.succeed(Option.fromUndefinedOr(control))
                  : Effect.fail(new Error("storage is away")),
              ),
            ),
          ),
        ),
      }),
      unknownApp: AppId.make("app_unknown"),
    };
  });

export type CatalogUpdatesTestHost = Effect.Success<ReturnType<typeof make>>;

export const withCatalogUpdatesHost = <A, E>(
  use: (host: CatalogUpdatesTestHost) => Effect.Effect<A, E>,
) => withCatalogFollowHost((host) => make(host).pipe(Effect.flatMap(use)));
