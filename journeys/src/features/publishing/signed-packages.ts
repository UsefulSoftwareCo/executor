import type { Feature } from "../../contracts/feature.ts";
import { cli, hostedApi, http, orgApi, orgRoute, reach } from "../../implementation/build.ts";

const publisherEndpoints = [
  orgApi("GET", "/app-packages/publisher"),
  orgApi("POST", "/app-packages/publisher/domain"),
  orgApi("DELETE", "/app-packages/publisher/domain"),
];
const organizationEndpoints = [
  orgApi("POST", "/apps/:app/package-versions"),
  orgApi("POST", "/app-packages/labels"),
  orgApi("GET", "/app-packages"),
  orgApi("GET", "/app-packages/resolve"),
  orgApi("GET", "/app-packages/bundle"),
  ...publisherEndpoints,
];

export const feature: Feature = {
  id: "publishing.signed-packages",
  title: "Signed package versions",
  summary:
    "Publish immutable, signed package versions under the organization's DID and its executor.community handle or a custom domain it verified, label them, and resolve and verify them from Executor's registry, ATProto clients or another registry.",
  reaches: [
    ...hostedApi(["Call the organization's HTTP API with a token"], organizationEndpoints),
    reach(
      "cloud-web",
      ["Sidebar", "Settings", "Publishing identity"],
      [orgRoute("/organization"), ...publisherEndpoints],
    ),
    reach(
      "cli",
      [
        "Run executor apps publisher, executor apps publisher claim --domain, executor apps publisher unclaim or executor apps publish-version --app with --commit",
      ],
      [
        cli("executor apps publisher"),
        cli("executor apps publisher claim"),
        cli("executor apps publisher unclaim"),
        cli("executor apps publish-version"),
      ],
    ),
    reach(
      "cloud-api",
      ["Read the public registry, or point an ATProto client at it"],
      [
        http("GET", "/api/registry/explore"),
        http("GET", "/api/registry/resolve"),
        http("GET", "/api/registry/package"),
        http("GET", "/xrpc/com.atproto.repo.getRecord"),
        http("GET", "/xrpc/com.atproto.repo.listRecords"),
        http("GET", "/xrpc/com.atproto.repo.describeRepo"),
        http("GET", "/xrpc/com.atproto.sync.getBlob"),
        http("GET", "/xrpc/com.atproto.identity.resolveHandle"),
        http("GET", "/publishers/:id/did.json"),
        http("GET", "/.well-known/did.json"),
        http("GET", "/.well-known/atproto-did"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/api/apps/:app/package-versions"),
        http("POST", "/api/app-packages/labels"),
        http("GET", "/api/app-packages"),
        http("GET", "/api/app-packages/resolve"),
        http("GET", "/api/app-packages/bundle"),
        http("GET", "/api/app-packages/publisher"),
        http("POST", "/api/app-packages/publisher/domain"),
        http("DELETE", "/api/app-packages/publisher/domain"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "publish-signed-version",
      outcome: "works",
      observed:
        "Publishing a commit as a package version returns the organization's DID, the version, its record CID and the bundle's sha256 integrity, attested by the registry.",
      proof:
        "Resolving the package by name returns the same DID, CID and integrity, with its signature and integrity verified.",
      surfaces: ["cloud-api"],
    },
    {
      id: "skill-listing-limit",
      outcome: "refuses",
      observed:
        "Publishing a signed version whose Explore skills exceed a budget reports the limit and names the offending file when the limit applies to a file.",
      proof: "The publish request reports what to fix and the rejected version stays off Explore.",
      surfaces: ["cloud-api", "cli"],
    },
    {
      id: "publisher-identity",
      outcome: "works",
      observed:
        "The organization's publisher shows its permanent DID, its executor.community handle as a package scope, its DID document URL and the /.well-known/atproto-did path a custom domain serves the DID at.",
      proof: "The DID document at that URL names the same DID and handle.",
      surfaces: ["cloud-api", "cloud-web", "cli"],
    },
    {
      id: "agent-prompt",
      outcome: "works",
      observed:
        "Copy prompt for your agent copies a prompt naming the organization's DID, the domain typed in, the /.well-known/atproto-did file to serve as plain text, the check for a DID the domain already serves, and the executor apps publisher claim and publish-version commands.",
      proof: "The copied prompt contains the DID and domain shown on the page.",
      surfaces: ["cloud-web"],
    },
    {
      id: "claim-custom-domain",
      outcome: "works",
      observed:
        "Verifying a domain that serves the organization's DID at /.well-known/atproto-did adds it as a verified package scope, and packages publish as @domain/name.",
      proof:
        "The DID document lists the domain first in alsoKnownAs, and a package published under it resolves to the organization's DID while the domain keeps serving it.",
      surfaces: ["cloud-api", "cloud-web", "cli"],
    },
    {
      id: "domain-mismatch",
      outcome: "refuses",
      observed:
        "Verifying a domain that does not serve the organization's DID says which DID to serve at /.well-known/atproto-did; when the domain serves another DID, such as a Bluesky handle's, it names that DID and suggests a subdomain.",
      proof: "The domain is not added to the organization's package scopes.",
      surfaces: ["cloud-api", "cloud-web", "cli"],
    },
    {
      id: "remove-custom-domain",
      outcome: "works",
      observed:
        "Removing the custom domain leaves only the executor.community scope, and nothing new publishes under the domain.",
      proof:
        "The DID document no longer names the domain, and versions published under it still resolve when pinned by DID and integrity.",
      surfaces: ["cloud-api", "cloud-web", "cli"],
    },
    {
      id: "invalid-domain",
      outcome: "refuses",
      observed:
        "Claiming an executor.community handle, a private name such as printer.local, or something that is not a domain says to use a public domain you control.",
      proof: "The organization's package scopes are unchanged.",
      surfaces: ["cloud-api", "cli"],
    },
    {
      id: "unclaimed-domain",
      outcome: "refuses",
      observed:
        "Publishing a package named under a domain the organization has not claimed says the caller may not publish under that name.",
      proof: "No package version is created.",
      surfaces: ["cloud-api"],
    },
    {
      id: "version-immutable",
      outcome: "refuses",
      observed:
        "Publishing a version that already exists with different files says versions are immutable and to publish a new version.",
      proof: "Resolving that version still returns the first CID and integrity.",
      surfaces: ["cloud-api"],
    },
    {
      id: "yank-version",
      outcome: "works",
      observed:
        "A yanked version is skipped when a range or the latest version is resolved, and a request for it by version alone says it is yanked.",
      proof:
        "Resolving it pinned by DID and integrity still returns it, labeled yanked, and its bundle still downloads.",
      surfaces: ["cloud-api"],
    },
    {
      id: "identity-changed",
      outcome: "refuses",
      observed:
        "Resolving a package pinned to a DID whose handle now belongs to another DID says the handle belongs to a different DID, naming both.",
      proof: "Nothing from the new DID is returned for the pinned request.",
      surfaces: ["cloud-api"],
    },
    {
      id: "private-package",
      outcome: "works",
      observed:
        "A private package version resolves for the organization that published it, with a bundle URL that downloads with the organization's credentials, and is not found for anyone else, publicly or from another organization.",
      proof: "Its records and bundle are absent from the public registry and ATProto reads.",
      surfaces: ["cloud-api"],
    },
    {
      id: "package-bound-to-app",
      outcome: "refuses",
      observed:
        "Publishing a version of a package from an app other than the one it was first published from says the caller may not publish under this package name, and labeling it as someone who cannot edit that app says the caller cannot access the app.",
      proof: "No version or label is added; the package's latest version is unchanged.",
      surfaces: ["cloud-api"],
    },
    {
      id: "only-admins-publish-versions",
      outcome: "refuses",
      observed:
        "Members who are not owners or admins, including an app's creator, are told that only organization owners and admins can publish a package version, and to ask one of them.",
      proof:
        "No package version is created, publicly or privately, and an owner publishes the same commit.",
      surfaces: ["cloud-api"],
    },
    {
      id: "removed-organization",
      outcome: "refuses",
      observed:
        "After an organization is deleted, its packages are not found by name or by DID and integrity, and its publisher DID document, ATProto records, repository, bundles and handle are not found.",
      proof:
        "Every public registry and ATProto read of the organization's packages answers not found.",
      surfaces: ["cloud-api"],
    },
    {
      id: "atproto-reads",
      outcome: "works",
      observed:
        "An ATProto client reads a published package's records, its bundle blob and the publisher's DID document through XRPC and did:web.",
      proof:
        "The record CIDs and the blob's hash match what the registry resolved, and the DID document names the organization's handle.",
      surfaces: ["cloud-api"],
    },
    {
      id: "new-format-icon",
      outcome: "works",
      observed:
        "Publishing a version of a new-format app (apps 2 or later) packs its ui/icon.svg as the package's icon, without deploying it first, and Explore lists the package with that icon.",
      proof:
        "/api/registry/explore names an image/svg+xml icon blob for the package, and an ATProto client reads exactly the committed ui/icon.svg's bytes from it.",
      surfaces: ["cloud-api"],
    },
    {
      id: "no-package-registry",
      outcome: "refuses",
      observed:
        "Publishing or resolving a signed package on an Executor without a package registry says this Executor does not host a package registry.",
      proof: "No package version is created.",
      surfaces: ["local-api", "self-host-api"],
    },
  ],
};
