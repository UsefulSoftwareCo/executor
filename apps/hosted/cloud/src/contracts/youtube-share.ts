import { Config, Schema } from "effect";

export const youTubeShareSetting = "EXECUTOR_YOUTUBE_SHARE";

// external: "on" stops an organization at its share, "count" only counts, and "off" does neither.
export const YouTubeShareMode = Schema.Literals(["on", "count", "off"]);
export type YouTubeShareMode = typeof YouTubeShareMode.Type;

export const youTubeShareChoice = Config.schema(YouTubeShareMode, youTubeShareSetting).pipe(
  Config.withDefault("on" as const),
);

// external: Google gives the shared client 10,000 units a day for all organizations together.
export const youTubeShareUnits = 2_500;
