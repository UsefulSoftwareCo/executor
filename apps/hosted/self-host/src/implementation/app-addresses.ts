import { appAddresses } from "@executor-js/hosted-server/app-ui";
import { Effect } from "effect";
import { appUiBaseUrl, appUiHostFormat } from "../contracts/config.ts";

export const selfHostAppAddresses = (dashboardOrigin: string) =>
  Effect.gen(function* () {
    return appAddresses(
      dashboardOrigin,
      yield* appUiBaseUrl(dashboardOrigin),
      yield* appUiHostFormat,
    );
  });
