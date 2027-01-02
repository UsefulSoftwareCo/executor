import { ConfigProvider, Effect } from "effect";
import { youTubeShareChoice } from "../../src/contracts/youtube-share.ts";

export const chosenShare = (setting: string | undefined) =>
  youTubeShareChoice.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({
        env: setting === undefined ? {} : { EXECUTOR_YOUTUBE_SHARE: setting },
      }),
    ),
  );
