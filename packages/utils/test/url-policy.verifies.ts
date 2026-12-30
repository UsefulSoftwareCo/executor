import type { TestFile } from "@executor-js/test-policy";

const ipv4Compatible = {
  defect:
    "IPv4-compatible IPv6 addresses (::a.b.c.d, a deprecated range) count as public, so a private IPv4 address written that way is admitted, the cloud metadata address included.",
  smallest:
    "https://[::169.254.169.254]/ with loopback disallowed, or a name resolving to ::a9fe:a9fe",
};

export default {
  id: "utils-url-policy",
  kind: "invariant",
  tests: {
    "no-private-destination": {
      title: "no spelling of a private address is admitted as a destination",
      invariant: "destination-never-a-private-address",
      knownDefects: { "ipv4-compatible-address-counts-as-public": ipv4Compatible },
    },
    "no-private-resolution": {
      title: "a name that resolves to any private address is refused",
      invariant: "resolved-name-never-reaches-a-private-address",
      knownDefects: { "ipv4-compatible-address-counts-as-public": ipv4Compatible },
    },
    "url-secrets-removed": {
      title: "cleaned text keeps no URL password, query or fragment",
      invariant: "url-secrets-removed-from-text",
    },
  },
} as const satisfies TestFile;
