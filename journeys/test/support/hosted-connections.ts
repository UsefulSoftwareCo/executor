import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Schema } from "effect";
import type { HostedVisitor } from "../../src/implementation/harness.ts";

const Organization = Schema.NonEmptyString.pipe(Schema.brand("OrganizationId"));

export const storedConnections = (person: HostedVisitor) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const api = yield* person.host.api(HostedApi);
    const organization = yield* Schema.decodeUnknownEffect(Organization)(person.organization.id);
    return yield* api.mcpConnections.list({ params: { organization } });
  }).pipe(Effect.orDie);
