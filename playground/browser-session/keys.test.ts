import { expect, it } from "@effect/vitest";
import {
  declaredGrant,
  profileDescriptor,
  profileGrant,
} from "../../packages/browser/src/policy.ts";
import { digest } from "../../packages/browser/src/state.ts";

const tenant = {
  organization: "org_1",
  snapshotKey: "a".repeat(64),
  resources: [
    { app: "app_1", url: "https://mail.example.com/", hosts: ["https://cdn.example.com"] },
  ],
};

// external: A changed key signs every saved profile out, so these values must never change.
it.each([
  ["https://example.com/", "7b7d4a3a2f03d891948f3b77f922d9dd1521fbd63fb3bd22ac68872ea6fa971b"],
  [
    "https://example.com/ watchers https://api.example.com",
    "68535896295877ca47dccf524761bdaabcb32698f0c8cefca96986977f345c58",
  ],
  [
    "https://mail.example.com/ https://api.example.com",
    "e6758e09876855efab6d6f508effdfd11118c7b79faa6f64e4cec3689771ff1a",
  ],
])("keeps the saved profile key of %s", (site, key) => {
  const grant = profileGrant(declaredGrant(tenant, "app_1", site), "acc_1");
  expect(grant && digest(profileDescriptor("org_1", grant))).toBe(key);
});
