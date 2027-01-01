import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { organizationsAtom } from "@executor-js/hosted-web/contracts/organization";
import { acknowledge, acknowledgedQuery } from "@executor-js/ui/contracts/mutations";
import type { HeldOrganization } from "@executor-js/hosted-server";
import { Cause, Effect, Match, Option, type Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { HttpClientError } from "effect/http";
import { ExecutorCloudApi } from "../../../src/contracts/api.ts";
import { CloudClient } from "./billing.ts";
import { userRemovalPreviewAtom } from "./user-removal.ts";

type Held = HttpApiGroup.Endpoints<(typeof ExecutorCloudApi.groups)["heldOrganizations"]>;
export type HeldOrganizationError =
  | HttpApiEndpoint.Errors<Held>
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

const fallback = "That didn't work. Try again.";
const message = Match.type<HeldOrganizationError>().pipe(
  Match.tags({
    HeldOrganizationNotFound: () =>
      "This organization was already restored, or its data is being erased.",
    OrganizationRemovalUnavailable: () => "This is unavailable right now. Try again shortly.",
    AuthenticationUnavailable: () => "Sign-in is unavailable. Try again shortly.",
    Unauthorized: () => "Your session has ended. Sign in again, then try again.",
    HttpClientError: () => "Could not reach the server. Check your connection and try again.",
  }),
  Match.orElse(() => fallback),
);
export const heldOrganizationError = (cause: Cause.Cause<HeldOrganizationError>) =>
  Option.match(Cause.findErrorOption(cause), { onSome: message, onNone: () => fallback });

export const heldOrganizationsAtom = acknowledgedQuery(
  CloudClient.query("heldOrganizations", "list", hydrated({})).pipe(revalidated, settles),
);

const noLongerHeld = (get: Atom.FnContext, { id, deletion }: HeldOrganization) => {
  acknowledge(get, heldOrganizationsAtom, ({ organizations }) => ({
    organizations: organizations.filter((held) => held.id !== id || held.deletion !== deletion),
  }));
  get.refresh(userRemovalPreviewAtom);
};

export const restoreOrganizationAtom = Atom.family((deletion: string) =>
  CloudClient.runtime.fn((held: HeldOrganization, get) =>
    Effect.flatMap(CloudClient, (client) =>
      client.heldOrganizations.restore({
        params: { organization: held.id },
        query: { deletion },
      }),
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          get.refresh(organizationsAtom);
          noLongerHeld(get, held);
        }),
      ),
    ),
  ),
);

export const eraseOrganizationAtom = Atom.family((deletion: string) =>
  CloudClient.runtime.fn((held: HeldOrganization, get) =>
    Effect.flatMap(CloudClient, (client) =>
      client.heldOrganizations.erase({ params: { organization: held.id }, query: { deletion } }),
    ).pipe(Effect.tap(() => Effect.sync(() => noLongerHeld(get, held)))),
  ),
);
