import { cloudSessionCookiePrefix } from "./browser.ts";
import { HostedAppUi } from "@executor-js/hosted-server/app-ui/contracts";
import { HostedApi, hostedApiDocument } from "@executor-js/hosted-server/contracts";
import {
  HostedHeldOrganizations,
  HostedOrganizationRemoval,
  HostedUserRemoval,
} from "@executor-js/hosted-server";
import { billingGroup } from "./billing.ts";
import { onboardingGroup } from "./onboarding.ts";
import { RequestRejection, withoutAnswers } from "@executor-js/sdk/core";
import { OpenApi } from "effect/http-api";

export const ExecutorCloudApi = HostedApi.add(HostedAppUi, billingGroup)
  .add(onboardingGroup)
  .add(HostedOrganizationRemoval)
  .add(HostedHeldOrganizations)
  .add(HostedUserRemoval)
  .middleware(RequestRejection)
  .annotate(OpenApi.Title, "Executor Cloud");

export const executorCloudApiDocument = (origin: string) =>
  withoutAnswers(hostedApiDocument(ExecutorCloudApi, origin, cloudSessionCookiePrefix(origin)), [
    "DeployLimitReached",
    "NewFormatAppsOff",
  ]);
