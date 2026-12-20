import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import type { AppId } from "@executor-js/sdk";
import { steadyPolling } from "@executor-js/ui/contracts/polling";
import { makeResourceAtoms } from "@executor-js/ui/contracts/resources";
import { DashboardClient } from "./api.ts";
import type { DashboardError } from "./errors.ts";

export type ResourceTarget = { readonly app: AppId };

export const resources = makeResourceAtoms<DashboardClient, DashboardError, ResourceTarget>(
  DashboardClient,
  {
    definitions: (request) =>
      DashboardClient.query("workflows", "definitions", request).pipe(revalidated, settles),
    runs: (request) =>
      DashboardClient.query("workflows", "list", request).pipe(revalidated, settles),
    webhooks: (request) =>
      DashboardClient.query("webhooks", "list", request).pipe(revalidated, settles),
    sources: (request) =>
      DashboardClient.query("webhooks", "sources", request).pipe(revalidated, settles),
    pollRuns: steadyPolling,
    pollWebhooks: steadyPolling,
  },
);
