import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-package-registry",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "publish-verify-and-read-over-atproto": {
      title:
        "a published version resolves verified, and ATProto clients read its records, blob and DID document",
      verifies: [
        "publishing.signed-packages/publish-signed-version",
        "publishing.signed-packages/atproto-reads",
        "http cloud POST /api/organizations/:organization/apps/:app/package-versions",
        "http cloud GET /api/registry/resolve",
        "http cloud GET /api/registry/package",
        "http cloud GET /xrpc/com.atproto.repo.getRecord",
        "http cloud GET /xrpc/com.atproto.repo.listRecords",
        "http cloud GET /xrpc/com.atproto.repo.describeRepo",
        "http cloud GET /xrpc/com.atproto.sync.getBlob",
        "http cloud GET /xrpc/com.atproto.identity.resolveHandle",
        "http cloud GET /publishers/:id/did.json",
        "http cloud GET /.well-known/did.json",
      ],
    },
    "publish-version-reports-skill-limit": {
      title: "signed publishing returns the offending skill file and budget over HTTP",
      verifies: [
        "publishing.signed-packages/skill-listing-limit",
        "http cloud POST /api/organizations/:organization/apps/:app/package-versions",
      ],
    },
    "new-format-icon-over-atproto": {
      title:
        "a new-format app's published version carries its ui/icon.svg as the package icon, listed by Explore and read back byte for byte over ATProto",
      verifies: [
        "publishing.signed-packages/new-format-icon",
        "http cloud GET /api/registry/explore",
        "http cloud GET /xrpc/com.atproto.sync.getBlob",
      ],
    },
    "immutable-and-yanked": {
      title:
        "a version cannot change its bytes, and a yanked version is skipped unless pinned by DID and integrity",
      verifies: [
        "publishing.signed-packages/version-immutable",
        "publishing.signed-packages/yank-version",
        "http cloud POST /api/organizations/:organization/app-packages/labels",
        "http cloud GET /api/organizations/:organization/app-packages/bundle",
      ],
    },
    "private-packages-isolated": {
      title:
        "a private package resolves only for its organization, and its bundle URL downloads only with the organization's session",
      verifies: [
        "publishing.signed-packages/private-package",
        "http cloud GET /api/organizations/:organization/app-packages",
        "http cloud GET /api/organizations/:organization/app-packages/bundle",
        "http cloud GET /api/organizations/:organization/app-packages/resolve",
      ],
    },
    "publisher-and-domain-refusals": {
      title:
        "the publisher shows the organization's DID and handle, and Executor or private names and unclaimed domains are refused",
      verifies: [
        "publishing.signed-packages/publisher-identity",
        "publishing.signed-packages/invalid-domain",
        "publishing.signed-packages/unclaimed-domain",
        "http cloud GET /api/organizations/:organization/app-packages/publisher",
        "http cloud POST /api/organizations/:organization/app-packages/publisher/domain",
        "http cloud DELETE /api/organizations/:organization/app-packages/publisher/domain",
      ],
    },
    "self-host-has-no-package-registry": {
      title:
        "self-host says it hosts no package registry, also to an editable app publishing or labeling a version",
      verifies: [
        "publishing.signed-packages/no-package-registry",
        "http self-host GET /api/organizations/:organization/app-packages",
        "http self-host GET /api/organizations/:organization/app-packages/publisher",
        "http self-host POST /api/organizations/:organization/apps/:app/package-versions",
        "http self-host POST /api/organizations/:organization/app-packages/labels",
      ],
    },
    "packages-bound-to-their-app": {
      title:
        "a package publishes only from the app it was first published from, and only someone who can edit that app labels it",
      verifies: [
        "publishing.signed-packages/package-bound-to-app",
        "http cloud POST /api/organizations/:organization/apps/:app/package-versions",
        "http cloud POST /api/organizations/:organization/app-packages/labels",
      ],
    },
    "only-admins-publish-versions": {
      title: "an organization's owner publishes a member's app as a version, and the member cannot",
      verifies: [
        "publishing.signed-packages/only-admins-publish-versions",
        "http cloud POST /api/organizations/:organization/apps/:app/package-versions",
      ],
    },
    "removed-organization-packages-not-found": {
      title:
        "once an organization is deleted, its packages, DID document, repository, blobs and handle are not found",
      verifies: [
        "publishing.signed-packages/removed-organization",
        "http cloud GET /api/registry/resolve",
        "http cloud GET /api/registry/package",
        "http cloud GET /publishers/:id/did.json",
        "http cloud GET /xrpc/com.atproto.repo.getRecord",
        "http cloud GET /xrpc/com.atproto.repo.describeRepo",
        "http cloud GET /xrpc/com.atproto.sync.getBlob",
        "http cloud GET /xrpc/com.atproto.identity.resolveHandle",
      ],
    },
  },
} as const satisfies TestFile;
