import { Effect } from "effect";
import {
  PUBLIC_RATE_LIMITS,
  memoryPublicRateLimit,
  noPublicRateLimit,
  type PublicRequest,
} from "../src/node/rate-limit.ts";

let now = 1_000_000;
const limit = memoryPublicRateLimit({ now: () => now });
const admit = (request: PublicRequest) => Effect.runSync(limit.admit(request));
const count = (request: PublicRequest, times: number) =>
  Array.from({ length: times }, () => admit(request)).filter((admission) => admission.admitted)
    .length;

const reader = { app: "app_a", address: "203.0.113.1", method: "GET" };
const writer = { app: "app_a", address: "203.0.113.2", method: "POST" };

const readsAdmitted = count(reader, 70);
const readRefusal = admit(reader);
const otherAddress = admit({ ...reader, address: "203.0.113.9" }).admitted;
const otherApp = admit({ ...reader, app: "app_b" }).admitted;
const writesAdmitted = count(writer, 15);
const writeRefusal = admit(writer);
const readsWhileWritesSpent = admit({ ...writer, method: "GET" }).admitted;
now += 6_000;
const writesAfterSixSeconds = count(writer, 5);
now += 60_000;
const readsAfterAMinute = count(reader, 70);

const crowd = memoryPublicRateLimit({
  limits: { ...PUBLIC_RATE_LIMITS, trackedAddresses: 3 },
  now: () => now,
});
for (const address of ["a", "b", "c"])
  Effect.runSync(crowd.admit({ app: "x", address, method: "GET" }));
now += 120_000;
const crowdAdmitsAFourth = Effect.runSync(
  crowd.admit({ app: "x", address: "d", method: "GET" }),
).admitted;

const full = memoryPublicRateLimit({
  limits: { ...PUBLIC_RATE_LIMITS, trackedAddresses: 3 },
  now: () => now,
});
for (const address of ["a", "b", "c"])
  Effect.runSync(full.admit({ app: "x", address, method: "GET" }));
const fullRefusesANewAddress = Effect.runSync(
  full.admit({ app: "x", address: "d", method: "GET" }),
);
const fullStillAdmitsAKnownAddress = Effect.runSync(
  full.admit({ app: "x", address: "a", method: "GET" }),
).admitted;

const unlimited = Array.from({ length: 500 }, () =>
  Effect.runSync(noPublicRateLimit.admit(writer)),
).every((admission) => admission.admitted);

console.log(
  JSON.stringify({
    limits: PUBLIC_RATE_LIMITS,
    readsAdmitted,
    readRefusal,
    otherAddress,
    otherApp,
    writesAdmitted,
    writeRefusal,
    readsWhileWritesSpent,
    writesAfterSixSeconds,
    readsAfterAMinute,
    crowdAdmitsAFourth,
    fullRefusesANewAddress,
    fullStillAdmitsAKnownAddress,
    unlimited,
  }),
);
