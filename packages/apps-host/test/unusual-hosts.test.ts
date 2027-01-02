import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appsWithHosts, appsWithHostsDatabase, hostMatches } from "../testing/unusual-hosts.ts";
import declarations from "./unusual-hosts.verifies.ts";

const Label = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{0,8}$/u));
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 65_535 }));
const given = { label: Label, port: Port };

const unusable = (label: string, port: number) => [
  `${label}.example.com.`,
  `${label}.example.com.:${port}`,
  `*.${label}.example.com.`,
  `${label}..example.com`,
  `.${label}.example.com`,
  `-${label}.example.com`,
  `${label}-.example.com`,
  `${"x".repeat(64)}.${label}.example.com`,
  `${label}.example.com:${port}00`,
];

const unreadable = [
  { unknownMethod: true },
  { unknownMethod: true, checked: true },
  { noMethods: true },
  { noProvider: true },
] as const;

const invalid = (provider: string) =>
  expect.stringContaining(
    `Account "parcels": Account provider "${provider}" has an invalid declaration: `,
  );

const withApps = <E>(
  body: (apps: Effect.Success<typeof appsWithHosts>) => Effect.Effect<unknown, E>,
) => Effect.flatMap(appsWithHosts, body).pipe(Effect.provide(appsWithHostsDatabase), Effect.scoped);

tests(declarations, {
  "a-saved-app-with-any-hosts-stays-listed": property(
    given,
    ({ label, port }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [
            ...unusable(label, port),
            `${label.toUpperCase()}.Example.com`,
            "[::1]",
            `[::1]:${port}`,
          ];
          const usual = [`${label}.example.com`];
          const before = yield* apps.saved({ hosts: usual });
          const odd = yield* apps.saved({ hosts });
          const after = yield* apps.saved({});
          const listed = yield* apps.listed;
          expect(listed.size).toBe(3);
          expect(listed.get(before)).toEqual([{ name: "parcels", hosts: usual }]);
          const read = hosts.map((host) => host.toLowerCase());
          expect(listed.get(odd)).toEqual([{ name: "parcels", hosts: read }]);
          expect(listed.get(after)).toEqual([{ name: "parcels", hosts: undefined }]);
          expect(yield* apps.requirement(odd)).toEqual(read);
        }),
      ),
    { runs: 3 },
  ),
  "an-unreadable-provider-hides-no-app": property(
    given,
    ({ label }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com`];
          const before = yield* apps.saved({ hosts });
          const broken = yield* Effect.forEach(unreadable, (declared) =>
            apps.saved({ hosts, ...declared }),
          );
          const after = yield* apps.saved({ hosts });
          expect(yield* Effect.isSuccess(apps.listed)).toBe(true);
          const listed = yield* apps.listed;
          expect(listed.get(before)).toEqual([{ name: "parcels", hosts }]);
          expect(listed.get(after)).toEqual([{ name: "parcels", hosts }]);
          for (const app of broken) expect(listed.get(app)).toEqual([]);
        }),
      ),
    { runs: 3 },
  ),
  "a-refused-deploy-changes-nothing": property(
    given,
    ({ label, port }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com:${port}`];
          const app = yield* apps.create;
          const refusals = [
            ...unusable(label, port).map((host) => ({
              declared: { hosts: [...hosts, host] },
              reason: `A host of "Parcels": "${host}" is not a host name.`,
            })),
            {
              declared: { hosts, unknownMethod: true as const },
              reason: `Account provider "Parcels" has an invalid declaration: `,
            },
          ];
          const refuseAll = Effect.forEach(refusals, ({ declared, reason }) =>
            Effect.map(apps.deploy(app, declared), (answer) => {
              expect(answer, reason).toEqual({
                refused: "VersionBuildFailed",
                said: expect.stringContaining(`Account "parcels": ${reason}`),
              });
            }),
          );
          yield* refuseAll;
          expect(yield* apps.activeVersion(app)).toBeUndefined();
          expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          const active = yield* apps.activeVersion(app);
          expect(active).toBeDefined();
          yield* refuseAll;
          expect(yield* apps.activeVersion(app)).toBe(active);
          expect((yield* apps.listed).get(app)).toEqual([{ name: "parcels", hosts }]);
        }),
      ),
    { runs: 3 },
  ),
  "a-corrected-deploy-repairs-the-app": property(
    given,
    ({ label, port }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com`];
          for (const declared of [
            { hosts: unusable(label, port) },
            { hosts, unknownMethod: true as const },
          ]) {
            const app = yield* apps.saved(declared);
            const saved = yield* apps.activeVersion(app);
            expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
            expect(yield* apps.activeVersion(app)).not.toBe(saved);
            expect((yield* apps.listed).get(app)).toEqual([{ name: "parcels", hosts }]);
          }
        }),
      ),
    { runs: 3 },
  ),
  "a-host-name-in-capitals-works": property(
    given,
    ({ label, port }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const name = `${label}.example.com`;
          const hosts = [name.toUpperCase(), `${name.toUpperCase()}:${port}`, "*.Example.ORG"];
          const app = yield* apps.create;
          expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          const read = hosts.map((host) => host.toLowerCase());
          expect((yield* apps.listed).get(app)).toEqual([{ name: "parcels", hosts: read }]);
          expect(yield* apps.requirement(app)).toEqual(read);
          const reached = [
            `https://${name}/`,
            `https://${name}:${port}/`,
            "https://a.example.org/",
          ];
          for (const [index, address] of reached.entries())
            expect(hostMatches(hosts[index] ?? "", new URL(address)), address).toBe(true);
        }),
      ),
    { runs: 3 },
  ),
  "a-run-without-a-readable-provider-is-refused": property(
    given,
    ({ label }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com`];
          const app = yield* apps.create;
          expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          const linked = yield* apps.connect(app);
          yield* apps.connect(app);
          yield* apps.link(app, linked);
          for (const declared of unreadable) {
            expect(yield* apps.key(app)).toEqual({ key: `key-${linked}` });
            yield* apps.spoil(app, { hosts, ...declared });
            expect(yield* apps.key(app)).toEqual({
              reason: "Unavailable",
              message: invalid("noProvider" in declared ? "parcels" : "Parcels"),
            });
            expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          }
          expect(yield* apps.key(app)).toEqual({ key: `key-${linked}` });
        }),
      ),
    { runs: 2 },
  ),
  "an-unreadable-provider-keeps-its-account": property(
    given,
    ({ label, port }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com`];
          const app = yield* apps.create;
          expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          yield* apps.link(app, yield* apps.connect(app));
          const before = yield* apps.kept(app);
          expect(before.map((rows) => rows.length)).toEqual([1, 1, 1, 0]);
          for (const declared of unreadable) {
            yield* apps.spoil(app, { hosts, ...declared });
            const uses = [
              apps.listed,
              apps.key(app),
              apps.accountsTab(app),
              apps.check(app),
              apps.deploy(app, { hosts: [`${label}.example.com.:${port}`] }),
              apps.deploy(app, { hosts, unknownMethod: true }),
            ];
            for (const use of uses) {
              yield* use;
              expect(yield* apps.kept(app)).toEqual(before);
            }
            expect(yield* apps.deployChanges(app, { hosts })).toEqual({
              required: [],
              noLongerRequired: [],
              needsReconnection: [],
            });
            expect(yield* apps.kept(app)).toEqual(before);
          }
        }),
      ),
    { runs: 2 },
  ),
  "the-accounts-tab-shows-the-problem": property(
    given,
    ({ label }) =>
      withApps((apps) =>
        Effect.gen(function* () {
          const hosts = [`${label}.example.com`];
          const app = yield* apps.create;
          expect(yield* apps.deploy(app, { hosts })).toBe("deployed");
          const account = yield* apps.connect(app);
          yield* apps.link(app, account);
          for (const declared of unreadable) {
            yield* apps.spoil(app, { hosts, ...declared });
            const name = "noProvider" in declared ? "parcels" : "Parcels";
            const check = { status: "failed", kind: "unverified", message: invalid(name) };
            expect(yield* apps.accountsTab(app)).toMatchObject({
              accounts: [
                {
                  name: "parcels",
                  owner: "app",
                  many: false,
                  linkedForYou: true,
                  provider: { id: null, name, hosts: [], methods: [], checked: false },
                  links: [{ account, state: "linked", checking: false, check }],
                  choices: [],
                },
              ],
            });
            expect(yield* apps.check(app)).toMatchObject(check);
          }
        }),
      ),
    { runs: 2 },
  ),
});
