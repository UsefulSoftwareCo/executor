import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import {
  parseDestination,
  redirectDestination,
  type HostEgress,
} from "@executor-js/utils/url-policy";
import { Did, Handle } from "../contracts/lexicons.ts";
import { DidDocument, PackageRegistryError } from "../contracts/registry.ts";
import { fromUtf8 } from "./bytes.ts";
import { publicKeyFromMultikey } from "./keys.ts";

export const plcDirectory = "https://plc.directory";
const maxDocumentBytes = 64 * 1024;
const maxRedirects = 5;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

const failure = (reason: "network" | "invalid-response" | "not-found" | "handle-mismatch") =>
  new PackageRegistryError({ reason });

export const didWebHost = (origin: string) => {
  const url = new URL(origin);
  return url.port === "" ? url.hostname : `${url.hostname}%3A${url.port}`;
};

export const hostedPublisherDid = (origin: string, id: string) =>
  Did.make(`did:web:${didWebHost(origin)}:publishers:${id}`);
export const registryDid = (origin: string) => Did.make(`did:web:${didWebHost(origin)}`);

export const didWebDocumentUrl = (did: string) => {
  if (!did.startsWith("did:web:")) return undefined;
  const segments = Option.liftThrowable(() =>
    did.slice("did:web:".length).split(":").map(decodeURIComponent),
  )();
  if (Option.isNone(segments)) return undefined;
  const [host = "", ...path] = segments.value;
  if (host === "" || path.some((segment) => segment === "" || segment.includes("/")))
    return undefined;
  return path.length === 0
    ? `https://${host}/.well-known/did.json`
    : `https://${host}/${path.join("/")}/did.json`;
};

export const documentFor = (input: {
  readonly did: Did;
  readonly handles: ReadonlyArray<string>;
  readonly keys: ReadonlyArray<string>;
  readonly pds: string;
}): DidDocument & { readonly "@context": ReadonlyArray<string> } => ({
  "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
  id: input.did,
  alsoKnownAs: input.handles.map((handle) => `at://${handle}`),
  verificationMethod: input.keys.map((key, index) => ({
    id: `${input.did}#${index === 0 ? "atproto" : `atproto-${input.keys.length - index}`}`,
    type: "Multikey",
    controller: input.did,
    publicKeyMultibase: key,
  })),
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: input.pds }],
});

export const documentKeys = (document: DidDocument) =>
  (document.verificationMethod ?? []).flatMap((method) => {
    if (method.type !== "Multikey" || method.publicKeyMultibase === undefined) return [];
    const key = publicKeyFromMultikey(method.publicKeyMultibase);
    return key === undefined ? [] : [key];
  });

export const documentPds = (document: DidDocument) => {
  const service = (document.service ?? []).find(
    (entry) =>
      (entry.id === "#atproto_pds" || entry.id === `${document.id}#atproto_pds`) &&
      entry.type === "AtprotoPersonalDataServer",
  );
  return typeof service?.serviceEndpoint === "string" ? service.serviceEndpoint : undefined;
};

export const documentHandles = (document: DidDocument) =>
  (document.alsoKnownAs ?? []).flatMap((alias) =>
    alias.startsWith("at://") ? [alias.slice("at://".length).toLowerCase()] : [],
  );

const readLimited = (response: HttpClientResponse.HttpClientResponse, limit: number) =>
  Effect.gen(function* () {
    const declared = Number(response.headers["content-length"] ?? "0");
    if (declared > limit) return yield* failure("invalid-response");
    const bytes = new Uint8Array(
      yield* response.arrayBuffer.pipe(Effect.mapError(() => failure("network"))),
    );
    if (bytes.length > limit) return yield* failure("invalid-response");
    return bytes;
  });

export const fetchPublic = (egress: HostEgress, url: string, limit: number) =>
  Effect.gen(function* () {
    let destination = parseDestination(url, egress.policy);
    for (let hop = 0; destination !== undefined && hop <= maxRedirects; hop++) {
      const response = yield* egress.client
        .execute(HttpClientRequest.get(destination.href).pipe(HttpClientRequest.acceptJson))
        .pipe(Effect.mapError(() => failure("network")));
      if (redirectStatuses.has(response.status)) {
        const location = response.headers.location;
        destination =
          location === undefined
            ? undefined
            : redirectDestination(location, destination, egress.policy);
        continue;
      }
      if (response.status === 404 || response.status === 400) return Option.none<Uint8Array>();
      if (response.status !== 200) return yield* failure("invalid-response");
      return Option.some(yield* readLimited(response, limit));
    }
    return yield* failure("network");
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));

export const fetchJson = <A>(
  egress: HostEgress,
  url: string,
  schema: Schema.Codec<A, unknown>,
  limit = maxDocumentBytes,
) =>
  fetchPublic(egress, url, limit).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<A>()),
        onSome: (bytes) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(fromUtf8(bytes) ?? "").pipe(
            Effect.map(Option.some),
            Effect.mapError(() => failure("invalid-response")),
          ),
      }),
    ),
  );

export const resolveRemoteDocument = (egress: HostEgress, did: Did, directory = plcDirectory) =>
  Effect.gen(function* () {
    const url = did.startsWith("did:plc:")
      ? `${directory}/${did}`
      : (didWebDocumentUrl(did) ?? null);
    if (url === null) return yield* failure("not-found");
    const document = yield* fetchJson(egress, url, DidDocument);
    if (Option.isNone(document) || document.value.id !== did) return yield* failure("not-found");
    return document.value;
  });

export const resolveRemoteHandle = (egress: HostEgress, handle: Handle) =>
  Effect.gen(function* () {
    const body = yield* fetchPublic(egress, `https://${handle}/.well-known/atproto-did`, 2048);
    if (Option.isNone(body)) return yield* failure("not-found");
    const did = Schema.decodeUnknownOption(Did)((fromUtf8(body.value) ?? "").trim());
    if (Option.isNone(did)) return yield* failure("invalid-response");
    return did.value;
  });
