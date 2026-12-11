import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { egressAdmits, isLoopbackHost } from "../src/implementation/egress.ts";
import declarations from "./egress.verifies.ts";

const octet = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));
const firstOctet = Schema.Literals([0, 8, 10, 100, 127, 169, 172, 192, 198, 224, 255]);
const label = Schema.Literals([
  "example",
  "registry",
  "api",
  "corp",
  "localhost-proxy",
  "127.0.0.1",
]);
const suffix = Schema.Literals(["com", "internal", "local", "lan", "localhost", "dev"]);
const v6 = {
  "::1": true,
  "[::1]": true,
  "::ffff:127.0.0.1": true,
  "::": false,
  "fe80::1": false,
  "fd00::1": false,
  "::ffff:10.0.0.1": false,
  "2001:db8::1": false,
} as const;

tests(declarations, {
  "only-loopback": property(
    {
      first: firstOctet,
      rest: Schema.Tuple([octet, octet, octet]),
      label,
      suffix,
      v6: Schema.Literals(Object.keys(v6) as Array<keyof typeof v6>),
      upper: Schema.Boolean,
    },
    ({ first, rest, label, suffix, v6: address, upper }) =>
      Effect.sync(() => {
        const v4 = [first, ...rest].join(".");
        const name = `${label}.${suffix}`;
        expect(isLoopbackHost(v4)).toBe(first === 127);
        expect(isLoopbackHost(upper ? name.toUpperCase() : name)).toBe(suffix === "localhost");
        expect(isLoopbackHost(upper ? "LOCALHOST" : "localhost")).toBe(true);
        expect(isLoopbackHost(address)).toBe(v6[address]);
      }),
  ),
  "registered-sockets": property(
    {
      registered: Schema.Tuple([octet, octet]),
      asked: Schema.Tuple([octet, octet]),
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      other: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      bracketed: Schema.Boolean,
    },
    ({ registered, asked, port, other, bracketed }) =>
      Effect.sync(() => {
        const host = `172.18.${registered.join(".")}`;
        const elsewhere = `172.18.${asked.join(".")}`;
        const sockets = new Set([`${host}:${port}`]);
        expect(egressAdmits(bracketed ? `[${host}]` : host, port, sockets)).toBe(true);
        expect(egressAdmits(host, String(port), sockets)).toBe(true);
        expect(egressAdmits(host, other, sockets)).toBe(other === port);
        expect(egressAdmits(elsewhere, port, sockets)).toBe(elsewhere === host);
        expect(egressAdmits(elsewhere, port, new Set())).toBe(false);
      }),
  ),
});
