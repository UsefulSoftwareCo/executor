import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeTenant, validateTenant } from "./src/policy.ts";
import { digest } from "./src/state.ts";

const shared = process.argv[2] === "--shared";
const [directory, organization, app, identity, expires, ...origins] = process.argv.slice(
  shared ? 3 : 2,
);
if (!directory || !organization || !app || !identity || !expires || !origins.length)
  throw new Error(
    "Expected a new private directory, organization, app, identity, ISO expiry and HTTPS origins",
  );
const expiresAt = Date.parse(expires);
if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Error("Invalid expiry");
const token = randomBytes(32).toString("base64url");
const tenant = validateTenant(
  decodeTenant(
    JSON.stringify({
      organization,
      snapshotKey: randomBytes(32).toString("hex"),
      grants: [
        {
          app,
          identity,
          ...(shared ? { sharedProfiles: true } : {}),
          tokenHash: digest(token),
          expiresAt,
          origins,
          startUrl: origins[0],
        },
      ],
    }),
  ),
);
await mkdir(directory, { mode: 0o700 });
const save = (name: string, data: string) =>
  writeFile(join(directory, name), data, { flag: "wx", mode: 0o600 });
await save("tenant.json", JSON.stringify(tenant));
if (!shared) await save("token", token);
await save("relay-key", randomBytes(32).toString("hex"));
