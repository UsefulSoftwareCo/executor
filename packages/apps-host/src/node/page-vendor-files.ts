import { Effect, FileSystem, Path } from "effect";
import { PAGE_VENDOR_DIRECTORY } from "../contracts/page-vendor.ts";
import { shippedVendor } from "./host-modules.ts";
import { PageBuildFailed } from "./page-build.ts";

export const shippedPageFiles = (directory: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(directory ?? (yield* shippedVendor), PAGE_VENDOR_DIRECTORY);
    return (file: string): Effect.Effect<Uint8Array, PageBuildFailed> =>
      file.split("/").includes("..")
        ? Effect.fail(
            new PageBuildFailed({
              stage: "output",
              message: `${file} is outside the page vendor set.`,
            }),
          )
        : fs.readFile(path.join(root, file)).pipe(
            Effect.mapError(
              () =>
                new PageBuildFailed({
                  stage: "output",
                  message: `${file} is not in the page vendor set this Executor ships.`,
                }),
            ),
          );
  });
