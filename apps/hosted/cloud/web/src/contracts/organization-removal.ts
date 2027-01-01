import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { organizationsAtom } from "@executor-js/hosted-web/contracts/organization";
import { acknowledge } from "@executor-js/ui/contracts/mutations";
import { Cause, Effect, Match, Option, type Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { HttpClientError } from "effect/http";
import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { ExecutorCloudApi } from "../../../src/contracts/api.ts";
import { CloudClient } from "./billing.ts";
import { heldOrganizationsAtom } from "./held-organizations.ts";
import { userRemovalPreviewAtom } from "./user-removal.ts";

type Removal = HttpApiGroup.Endpoints<(typeof ExecutorCloudApi.groups)["organizationRemoval"]>;
export type OrganizationRemovalError =
  | HttpApiEndpoint.Errors<Removal>
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

const message = Match.type<OrganizationRemovalError>().pipe(
  Match.tags({
    AppWorkflowsActive: () =>
      "A workflow is still running. Wait for it to finish, then delete the organization.",
    AccountWorkflowsActive: () =>
      "A running workflow is still using a saved account. Wait for it to finish, then delete the organization.",
    OrganizationNotRestorable: () =>
      "Executor can't keep this organization for you to restore right now, so it was not deleted. Read again what deleting it does, then decide.",
    OrganizationForbidden: () => "Only an organization owner can delete it.",
    OrganizationRemovalUnavailable: () => "Deletion is unavailable right now. Try again shortly.",
    AuthenticationUnavailable: () => "Sign-in is unavailable. Try again shortly.",
    HttpClientError: () => "Could not reach the server. Check your connection and try again.",
  }),
  Match.orElse(() => "The organization could not be deleted. Try again."),
);
export const organizationRemovalError = (cause: Cause.Cause<OrganizationRemovalError>) =>
  Option.match(Cause.findErrorOption(cause), {
    onSome: message,
    onNone: () => "The organization could not be deleted. Try again.",
  });

export const organizationRemovalPreviewAtom = Atom.family((organization: OrganizationId) =>
  CloudClient.query("organizationRemoval", "preview", hydrated({ params: { organization } })).pipe(
    revalidated,
    settles,
  ),
);

export const deleteOrganizationAtom = Atom.family((organization: OrganizationId) =>
  CloudClient.runtime.fn((promised: { readonly restorable: boolean }, get) =>
    Effect.flatMap(CloudClient, (client) =>
      client.organizationRemoval[promised.restorable ? "hold" : "remove"]({
        params: { organization },
      }),
    ).pipe(
      Effect.tap((removed) =>
        Effect.sync(() => {
          acknowledge(get, organizationsAtom, (current) =>
            current.filter((entry) => entry.id !== removed.organization),
          );
          get.refresh(heldOrganizationsAtom);
          get.refresh(userRemovalPreviewAtom);
        }),
      ),
      Effect.tapError(() =>
        Effect.sync(() => get.refresh(organizationRemovalPreviewAtom(organization))),
      ),
    ),
  ),
);
