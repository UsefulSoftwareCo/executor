import { Atom } from "effect/reactivity";
import { hydrated } from "@executor-js/ui/contracts/http";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import type { AppId } from "@executor-js/sdk";
import {
  pollingQuery,
  unsettledRuns,
  unsettledWebhooks,
  whileLoaded,
} from "@executor-js/ui/contracts/polling";
import { makeResourceAtoms } from "@executor-js/ui/contracts/resources";
import { HostedClient } from "./api.ts";
import type { HostedError } from "./errors.ts";
import { retainProtectedFailure } from "./protected-query.ts";

export type ResourceTarget = {
  readonly organization: OrganizationReference;
  readonly app: AppId;
};

export const resources = makeResourceAtoms<HostedClient, HostedError, ResourceTarget>(
  HostedClient,
  {
    definitions: (request) =>
      HostedClient.query("workflows", "definitions", request).pipe(revalidated, settles),
    runs: (request) => HostedClient.query("workflows", "list", request).pipe(revalidated, settles),
    webhooks: (request) =>
      HostedClient.query("webhooks", "list", request).pipe(revalidated, settles),
    sources: (request) =>
      HostedClient.query("webhooks", "sources", request).pipe(revalidated, settles),
    retainFailure: retainProtectedFailure,
    pollRuns: { active: unsettledRuns },
    pollWebhooks: { active: unsettledWebhooks },
  },
);

export const savedDeliveries = Atom.family((params: ResourceTarget) =>
  pollingQuery(
    HostedClient.query("webhooks", "savedDeliveries", hydrated({ params })).pipe(
      revalidated,
      settles,
    ),
    { active: whileLoaded((rows) => rows.some(({ waiting }) => waiting > 0)) },
  ),
);
