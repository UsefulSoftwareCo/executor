import { PublicListingIconsHost, type Executor } from "@executor-js/sdk/core";
import { Effect } from "effect";
import type { DataStep, DataStepMode } from "../contracts/data-steps.ts";

export interface PublicListingIconsHostServices {
  readonly executor: Executor;
}

export const publicListingIconsStepName = "14_public_listing_icons";

export const publicListingIconsStep = (
  host: PublicListingIconsHostServices,
  name: string,
): DataStep<never> => {
  const icons = host.executor[PublicListingIconsHost];
  return {
    name,
    retry: ["unavailable"],
    items: icons.missing.pipe(
      Effect.map((listings) =>
        listings.map((listing) => ({
          id: listing.name,
          owner: listing.owner,
          run: (mode: DataStepMode) =>
            icons
              .record(listing.name, mode === "apply")
              .pipe(Effect.catch(() => Effect.succeed("unavailable"))),
        })),
      ),
    ),
  };
};
