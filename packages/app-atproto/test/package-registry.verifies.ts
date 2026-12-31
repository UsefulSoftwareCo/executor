import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-atproto-package-registry",
  kind: "invariant",
  tests: {
    "bundles-content-addressed": {
      title:
        "a bundle's bytes, CID and integrity depend only on its files, and any flipped byte fails",
      invariant: "package-bundles-content-addressed",
    },
    "identity-pinned-by-did": {
      title:
        "a handle moved to another DID is refused for a DID pin and still fetched by DID and hash",
      invariant: "package-identity-pinned-by-did",
    },
    "versions-immutable": {
      title: "a published version never changes bytes, visibility, publisher or source app",
      invariant: "package-versions-immutable",
    },
    "labels-signal-not-delete": {
      title:
        "yanked versions are skipped for new resolution but stay fetchable when pinned by DID and integrity",
      invariant: "package-labels-signal-not-delete",
    },
    "federated-packages-verified": {
      title:
        "an external PDS package resolves only when DID, handle, signature and hash all verify",
      invariant: "federated-packages-verified-end-to-end",
    },
    "hosted-repos-federate-over-xrpc": {
      title: "one registry resolves another's hosted packages through its XRPC and DID routes",
      invariant: "hosted-packages-federate-over-xrpc",
    },
    "complete-skill-listings": {
      title:
        "a signed pack lists every supported skill and companion, all readable over public HTTP",
      invariant: "package-complete-skill-listings",
    },
    "oversize-skills-refused-before-publish": {
      title:
        "skill and version byte budgets refuse oversize publishes without writing partial records",
      invariant: "package-skill-budgets-before-publish",
    },
    "previews-served-while-published": {
      title:
        "a published preview is served sandboxed under its CID while a public version shows it, and not after it is yanked",
      invariant: "package-previews-served-while-published",
    },
    "private-packages-isolated": {
      title: "a private package is visible only to its organization on every read",
      invariant: "private-packages-never-public",
    },
    "custom-domain-verified-live": {
      title:
        "a claimed domain names the DID while it serves it; revoking it stops name resolution but not DID pins",
      invariant: "custom-domain-handles-verified-live",
    },
    "custom-domain-claim-requires-served-did": {
      title:
        "a domain is claimed only while it serves the claimer's DID, and Executor or private names never are",
      invariant: "custom-domain-claim-requires-served-did",
    },
    "custom-domain-moves-with-served-did": {
      title:
        "a domain moves to the organization whose DID it now serves, and the old DID's releases stay pinned",
      invariant: "custom-domain-moves-with-served-did",
    },
    "removed-organizations-serve-nothing": {
      title:
        "a removed organization's handles, DID document, repository and bundles are not found, and purging it deletes its publisher",
      invariant: "removed-organization-packages-unreachable",
    },
    "outbound-redirects-checked": {
      title:
        "every redirect the registry follows is checked against the egress policy, and chains past five hops are refused",
      invariant: "package-fetches-check-every-redirect",
    },
    "undecodable-dids-not-found": {
      title:
        "a did:web with escapes that do not decode is not found, and no document is fetched for it",
      invariant: "package-undecodable-dids-not-found",
    },
  },
} as const satisfies TestFile;
