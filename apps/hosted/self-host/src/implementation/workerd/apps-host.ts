import {
  PAGE_VENDOR_DIRECTORY,
  PageBuilder,
  PageStore,
  controlHandler,
  copyShippedVendorSetsIntoTheInstanceStore,
  defaultFileLimits,
  diskServiceFileSystem,
  fileSystemStores,
  localPageStore,
  memoryPublicRateLimit,
  localVersionStore,
  VersionStore,
  makeAppsHost,
  noPageBuilder,
  workerSocket,
  type CapabilitiesHandler,
} from "@executor-js/apps-host/portable";
import { Effect, FileSystem, Layer, Path, Ref } from "effect";
import { HttpEffect } from "effect/http";
import type { SelfHostAppsPlatform } from "../apps-host.ts";
import type { HttpBinding } from "./bindings.ts";

export interface AppsHostBindings {
  readonly APPS_HOST: HttpBinding;
  readonly APPS_HOST_DATA: HttpBinding;
  readonly APPS_HOST_SHIPPED: HttpBinding;
  readonly APPS_HOST_AUTH: string;
}

const disk = (binding: HttpBinding) =>
  Layer.mergeAll(
    Layer.succeed(
      FileSystem.FileSystem,
      diskServiceFileSystem({
        fetch: (input, init) => binding.fetch(new Request(input, init)),
      }),
    ),
    Path.layer,
  );

const storage = (env: AppsHostBindings) => disk(env.APPS_HOST_DATA);

const shippedPageChunk = (env: AppsHostBindings) => (file: string) =>
  file.split("/").includes("..")
    ? Effect.fail(new Error(`${file} is outside the page vendor set.`))
    : Effect.flatMap(FileSystem.FileSystem, (fs) =>
        fs.readFile(`/${PAGE_VENDOR_DIRECTORY}/${file}`),
      ).pipe(
        Effect.mapError(
          () => new Error(`${file} is not in the page vendor set this Executor ships.`),
        ),
        Effect.provide(disk(env.APPS_HOST_SHIPPED)),
      );

const stores = (env: AppsHostBindings) =>
  fileSystemStores("/", defaultFileLimits).pipe(Effect.provide(storage(env)));

export const workerdAppsHost = (env: AppsHostBindings) =>
  Effect.gen(function* () {
    const send = (request: Request) => env.APPS_HOST.fetch(request);
    const stored = yield* stores(env);
    const capabilities = yield* Ref.make<CapabilitiesHandler | undefined>(undefined);
    const pages = yield* Effect.all({
      store: Effect.service(PageStore),
      builder: Effect.service(PageBuilder),
      versions: Effect.service(VersionStore),
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          localPageStore("/pages"),
          localVersionStore("/versions"),
          noPageBuilder,
        ).pipe(Layer.provide(storage(env))),
      ),
    );
    const platform: SelfHostAppsPlatform = {
      start: (control) =>
        copyShippedVendorSetsIntoTheInstanceStore(stored, "/").pipe(
          Effect.provide(disk(env.APPS_HOST_SHIPPED)),
          Effect.andThen(Ref.set(capabilities, control.capabilities)),
          Effect.as(
            makeAppsHost(
              {
                origin: "http://apps-host.internal",
                secret: env.APPS_HOST_AUTH,
                send,
                socket: workerSocket(send),
              },
              stored,
            ),
          ),
        ),
      pages: { ...pages, rateLimit: memoryPublicRateLimit() },
    };
    const control = HttpEffect.toWebHandler(
      Effect.flatMap(Ref.get(capabilities), (handler) =>
        controlHandler(stored, handler, shippedPageChunk(env)),
      ).pipe(Effect.provide(storage(env))),
    );
    return { platform, control };
  });
