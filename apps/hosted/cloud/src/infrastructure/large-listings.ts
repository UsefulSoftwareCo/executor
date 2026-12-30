import type { ToolListingPolicy } from "@executor-js/sdk/core";
import { Context } from "effect";

export const LargeListings = Context.Reference<ToolListingPolicy["large"]>(
  "@executor-js/cloud/LargeListings",
  { defaultValue: () => undefined },
);
