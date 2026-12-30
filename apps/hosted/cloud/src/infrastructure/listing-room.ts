import type { ToolListingPolicy } from "@executor-js/sdk/core";
import { Context } from "effect";

export const ListingRoomSetting = Context.Reference<ToolListingPolicy["room"]>(
  "@executor-js/cloud/ListingRoomSetting",
  { defaultValue: () => undefined },
);
