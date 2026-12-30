import { Schema } from "effect";
import { DestinationName, destinations, type Destination } from "../contracts/release.ts";

export const destinationVariable = "EXECUTOR_RELEASE_DESTINATION";

export const currentDestination = (): Destination => {
  const value = process.env[destinationVariable] ?? "rehearsal";
  const name = Schema.decodeUnknownOption(DestinationName)(value);
  if (name._tag === "None")
    throw new Error(
      `${destinationVariable} must be public or rehearsal, not ${JSON.stringify(value)}`,
    );
  return destinations[name.value];
};

export const feedUrl = () => currentDestination().feedUrl;
