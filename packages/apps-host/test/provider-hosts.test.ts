import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { hostProblems, type HostPolicy } from "../src/node/provider-hosts.ts";
import declarations from "./provider-hosts.verifies.ts";

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 65_535 }));
const Byte = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 254 }));
const Reach = Schema.Literals(["all", "listed", "none"]);
const setting = "EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS";

const problems = (hosts: ReadonlyArray<string>, policy: HostPolicy) =>
  hostProblems(
    {
      accounts: [
        { name: "parcels", owner: "user", provider: { name: "Parcels", auth: {}, hosts } },
      ],
    } as never,
    policy,
  );

tests(declarations, {
  "a-refused-address-says-what-to-use": property(
    { a: Byte, b: Byte, port: Port, withPort: Schema.Boolean, allowLoopbackHttp: Schema.Boolean },
    ({ a, b, port, withPort, allowLoopbackHttp }) =>
      Effect.sync(() => {
        const end = withPort ? `:${port}` : "";
        const said = (host: string, privateReach: HostPolicy["privateReach"]) => {
          const [only, ...more] = problems([`${host}${end}`, "api.example.com"], {
            allowLoopbackHttp,
            privateReach,
          });
          expect(more).toEqual([]);
          expect(only).toContain(
            `Account "parcels": A host of "Parcels": "${host}${end}" is an IP address, not a host name.`,
          );
          return only ?? "";
        };
        for (const host of [`10.${a}.${b}.7`, `192.168.${a}.${b}`, `[fd12::${a}]`]) {
          const all = said(host, "all");
          expect(all).toContain("Use the service's host name instead.");
          expect(all).not.toContain(setting);
          const listed = said(host, "listed");
          expect(listed).toContain("Use the service's host name instead.");
          expect(listed).toContain("administrator");
          expect(listed).toContain(`"http://service.internal${end}", goes into ${setting}`);
          expect(listed).not.toContain(`http://${host}`);
          const none = said(host, "none");
          expect(none).toContain("cannot reach private addresses");
          expect(none).toContain("public internet");
          expect(none).not.toContain(setting);
        }
        for (const [written, entry] of [
          ["80", "http://service.internal"],
          ["443", "https://service.internal"],
          ["8080", "http://service.internal:8080"],
        ])
          expect(
            problems([`10.0.0.7:${written}`], { allowLoopbackHttp, privateReach: "listed" })[0],
          ).toContain(`such as "${entry}", goes into`);
        for (const reach of ["all", "listed", "none"] as const) {
          const policy = { allowLoopbackHttp, privateReach: reach };
          const [bare] = problems([`2606:4700:4700::${1_000 + a}`], policy);
          expect(bare).toMatch(/an IP address.*Use the service's host name instead\.$/u);
          const [noPort] = problems(["api.example.com:abc"], policy);
          expect(noPort).toMatch(/is not a host name\.$/u);
        }
        for (const host of [`8.8.${a}.${b}`, `[2606:4700::${a}]`])
          for (const reach of ["all", "listed", "none"] as const) {
            const message = said(host, reach);
            expect(message).toContain("Use the service's host name instead.");
            expect(message).not.toContain("private");
            expect(message).not.toContain(setting);
          }
      }),
  ),
  "host-names-stay-accepted": property(
    { port: Port, privateReach: Reach },
    ({ port, privateReach }) =>
      Effect.sync(() => {
        const open = { allowLoopbackHttp: true, privateReach };
        const closed = { allowLoopbackHttp: false, privateReach };
        const names = [
          "api.example.com",
          `api.example.com:${port}`,
          "*.example.com",
          "depot.internal",
          `depot.internal:${port}`,
          "localhost",
        ];
        expect(problems(names, open)).toEqual([]);
        expect(problems(names, closed)).toEqual([]);
        for (const own of [`127.0.0.1:${port}`, "127.0.0.1", `[::1]:${port}`]) {
          expect(problems([own], open)).toEqual([]);
          expect(problems([own], closed)).toHaveLength(1);
        }
        expect(problems(["*.com"], open)[0]).toContain("covers too much");
        expect(problems(["https://api.example.com/v1"], open)[0]).toContain("is not a host name");
      }),
  ),
});
