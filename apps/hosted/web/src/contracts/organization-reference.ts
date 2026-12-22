import { dashboardHttpClient } from "@executor-js/ui/contracts/http";
import {
  OrganizationAccess,
  OrganizationId,
  OrganizationReference,
} from "@executor-js/hosted-server/organization";
import { Effect, Equal, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Atom } from "effect/reactivity";
import { parseUrl } from "@executor-js/utils/url";

export const organizationTargetAtom = Atom.family((reference: OrganizationReference) =>
  Atom.make<OrganizationId | undefined>(undefined).pipe(
    Atom.serializable({
      key: `hosted:organization-target:${reference}`,
      schema: Schema.UndefinedOr(OrganizationId),
    }),
    Atom.keepAlive,
  ),
);
export const organizationPresentationAtom = Atom.family((id: OrganizationId) =>
  Atom.make<OrganizationAccess | undefined>(undefined).pipe(
    Atom.withEquality(Equal.equals),
    Atom.serializable({
      key: `hosted:organization-presentation:${id}`,
      schema: Schema.UndefinedOr(OrganizationAccess),
    }),
    Atom.keepAlive,
  ),
);
export const organizationAccessVersionAtom = Atom.make(0).pipe(Atom.keepAlive);
const decodeReference = (value: string) =>
  Option.liftThrowable(decodeURIComponent)(value).pipe(
    Option.flatMap(Schema.decodeUnknownOption(OrganizationReference)),
  );
export const actingOrganizationHeader = "x-executor-organization";
const pageOrganization = /^\/org\/([^/]+)/u;
const actingOrganization = (get: Atom.AtomContext) => {
  const page = globalThis.location?.pathname;
  const encoded = page === undefined ? undefined : pageOrganization.exec(page)?.[1];
  if (encoded === undefined) return undefined;
  const reference = decodeReference(encoded);
  return Option.isNone(reference)
    ? undefined
    : get.registry.get(organizationTargetAtom(reference.value));
};
export const organizationHttpClient = (get: Atom.AtomContext) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      client.pipe(
        HttpClient.mapRequest((request) => {
          const url = parseUrl(request.url, "https://executor.invalid");
          if (url?.pathname.startsWith("/dashboard/api/apps-host/") === true) {
            const organization = actingOrganization(get);
            return organization === undefined
              ? request
              : HttpClientRequest.setHeader(request, actingOrganizationHeader, organization);
          }
          if (url === null || !url.pathname.startsWith("/api/organizations/")) return request;
          const segments = url.pathname.split("/");
          const encoded = segments[3];
          if (encoded === undefined) return request;
          const reference = decodeReference(encoded);
          if (Option.isNone(reference)) return request;
          const id = get.registry.get(organizationTargetAtom(reference.value));
          if (id === undefined) return request;
          segments[3] = encodeURIComponent(id);
          url.pathname = segments.join("/");
          return HttpClientRequest.setUrl(
            request,
            request.url.startsWith("/") ? url.pathname + url.search : url.href,
          );
        }),
      ),
    ),
  ).pipe(Layer.provide(dashboardHttpClient));
