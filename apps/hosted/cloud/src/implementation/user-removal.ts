import {
  audited,
  CurrentPrincipal,
  previewUserRemoval,
  removeUser,
} from "@executor-js/hosted-server";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  dispatchAcceptedRemoval,
  OrganizationRemovalStart,
} from "../infrastructure/organization-removal-workflow.ts";
import { OrganizationRemovalRecovery } from "../infrastructure/organization-removal-recovery.ts";
import { ExecutorCloudApi } from "../contracts/api.ts";

export const userRemovalHandlers = HttpApiBuilder.group(
  ExecutorCloudApi,
  "userRemoval",
  (handlers) =>
    Effect.gen(function* () {
      const start = yield* OrganizationRemovalStart;
      const recover = yield* OrganizationRemovalRecovery;
      return handlers
        .handle("preview", () => previewUserRemoval)
        .handle("remove", () =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal;
            const { removed, begun } = yield* removeUser;
            for (const removal of begun) yield* dispatchAcceptedRemoval(start, recover, removal);
            return { removed, user: principal.userId };
          }).pipe(
            audited("user.delete", { kind: "user", id: (result) => result.user }),
            Effect.map((result) => result.removed),
          ),
        );
    }),
);
