import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Exit, Schema } from "effect";
import {
  addressAnswerMs,
  privateAddressesNamed,
  privateAddressWarnings,
} from "../src/node/private-addresses.ts";
import { refusedAddresses, type AddressRule } from "../src/worker/address-access.ts";
import { statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./private-addresses.verifies.ts";

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 65_535 }));
const Private = Schema.Literals([
  "10.1.2.3",
  "192.168.7.9",
  "127.0.0.1",
  "localhost",
  "[fd00::7]",
  "depot",
  "depot.internal",
  "depot.lan",
]);
const Scheme = Schema.Literals(["http", "https"]);
const setting = "EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS";

const account = (name: string, hosts: ReadonlyArray<string>) => ({
  name: name.toLowerCase(),
  owner: "user" as const,
  provider: { name, auth: {}, hosts },
});

const warned = (
  rule: AddressRule,
  files: Readonly<Record<string, string>>,
  hosts: ReadonlyArray<string> = [],
) =>
  privateAddressWarnings(hosts.length === 0 ? [] : [account("Parcels", hosts)], files, (asked) =>
    Effect.sync(() => refusedAddresses(rule, asked)),
  );

const selfHost: AddressRule = { APPS_PRIVATE_FETCH: false, APPS_PRIVATE_ORIGINS: [] };
const cloud: AddressRule = {};

tests(declarations, {
  "a-call-says-what-would-allow-it": property(
    {},
    () =>
      Effect.gen(function* () {
        const elsewhere = "http://10.9.8.7:8443";
        const host = yield* statelessHostWith(undefined, undefined, (service) => ({
          privateOrigins: [service, elsewhere],
        }));
        const ask = (to: string) =>
          Effect.promise(() =>
            host.json<{ readonly text?: string; readonly refused?: string }>("POST", "/ask", {
              to,
            }),
          );
        expect(yield* ask(`${host.service}/parcels`), host.output()).toMatchObject({ text: "ok" });
        const other = "http://10.1.2.3:8080";
        const { refused } = yield* ask(`${other}/v1?key=secret`);
        expect(refused).toContain("Executor refused this request to 10.1.2.3:8080");
        expect(refused).toContain(`add "${other}" to ${setting}`);
        expect(refused).not.toContain("secret");
        expect(refused).not.toContain(elsewhere);
        const answer = yield* Effect.promise(() =>
          host.refusedAddresses([host.service, other, "https://api.example.com"]),
        );
        expect(answer).toEqual({ refused: [other], canBeAllowed: true });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-refused-address-is-named-at-deploy": property(
    { host: Private, port: Port, scheme: Scheme },
    ({ host, port, scheme }) =>
      Effect.gen(function* () {
        const origin = `${scheme}://${host}:${port}`;
        const files = { "src/index.ts": `const base = "${origin}/v1";\nconst same = "${origin}";` };
        const said = yield* warned(selfHost, files);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`src/index.ts names ${origin}, a private address`);
        expect(said[0]).toContain(`add "${origin}" to ${setting}`);
        const onCloud = yield* warned(cloud, files);
        expect(onCloud).toHaveLength(1);
        expect(onCloud[0]).toContain("no setting changes that");
        expect(onCloud[0]).not.toContain(setting);

        const listed = yield* warned(selfHost, {}, [`${host}:${port}`]);
        expect(listed).toHaveLength(1);
        expect(listed[0]).toContain(`The provider “Parcels” lists ${host}:${port}, a private`);
        for (const each of ["http", "https"])
          expect(listed[0]).toContain(`"${each}://${host}:${port}"`);
        expect(yield* warned(selfHost, files, [`${host}:${port}`])).toHaveLength(1);

        const mapped = yield* warned(selfHost, {
          "index.ts": `const base = "${scheme}://[::ffff:10.0.0.1]:${port}/";`,
        });
        expect(mapped[0]).toContain(`add "${scheme}://10.0.0.1:${port}" to ${setting}`);
        expect(mapped[0]).toContain("Change the app to call 10.0.0.1");

        const allowed: AddressRule = { APPS_PRIVATE_FETCH: false, APPS_PRIVATE_ORIGINS: [origin] };
        expect(yield* warned(allowed, files, [`${host}:${port}`])).toEqual([]);
        expect(yield* warned({ APPS_PRIVATE_FETCH: true }, files, [`${host}:${port}`])).toEqual([]);
        const open = { "index.ts": `const base = "${scheme}://api.example.com:${port}/v1";` };
        expect(yield* warned(selfHost, open, ["api.example.com", "*.example.com"])).toEqual([]);
      }),
  ),
  "placeholders-say-nothing": property({ port: Port, scheme: Scheme }, ({ port, scheme }) =>
    Effect.gen(function* () {
      const line = `const base = "${scheme}://10.1.2.3:${port}";`;
      for (const files of [
        { "index.ts": `// ${line}\n/* ${line} */\nrun();` },
        { "index.test.ts": line, "ui/page.tsx": line, "README.md": line },
        { "index.ts": `const url = new URL(request.url, "${scheme}://localhost:${port}");` },
        { "index.ts": `const url = new URL(\n  path,\n  "${scheme}://localhost:${port}/",\n);` },
        { "index.ts": `const at = "${scheme}://depot.internal" + ":${port}";` },
        { "index.ts": `const at = \`${scheme}://depot.internal\${":" + port}/v1\`;` },
        { "index.ts": `const at = "${scheme}://depot.internal".concat(":", port);` },
        {
          "index.ts": `new Request("${scheme}://localhost/mcp"); new Request("${scheme}://app/");`,
        },
        { "index.ts": `const at = "${scheme}://user:word@example.com/";` },
      ])
        expect(yield* warned(cloud, files), JSON.stringify(files)).toEqual([]);
      const beside = `const from = new URL(request.url)\nconst all = [from.origin, "${scheme}://10.1.2.3:${port}"]\n`;
      expect(yield* warned(cloud, { "index.ts": beside })).toHaveLength(1);
      const inside = `new URL(new URL(request.url).pathname, "${scheme}://localhost:${port}")`;
      expect(yield* warned(cloud, { "index.ts": inside })).toEqual([]);
      for (const path of [`"/draft)"`, `'/a\\')('`, "`/)${id}`", `"/(" + list.join(")")`])
        expect(
          yield* warned(cloud, {
            "index.ts": `const at = new URL(${path}, "${scheme}://localhost:${port}").pathname;`,
          }),
          path,
        ).toEqual([]);
      const after = `run(new URL("/(", request.url), "${scheme}://10.1.2.3:${port}");`;
      expect(yield* warned(cloud, { "index.ts": after })).toHaveLength(1);
      const asked: Array<string> = [];
      yield* privateAddressWarnings(
        [account("Parcels", ["api.example.com"])],
        { "index.ts": `const base = "${scheme}://api.example.com";` },
        (addresses) =>
          Effect.sync(() => {
            asked.push(...addresses);
            return { refused: addresses, canBeAllowed: true };
          }),
      );
      expect(asked).toEqual([]);
    }),
  ),
  "many-addresses-stay-one-answer": property({ port: Port }, ({ port }) =>
    Effect.gen(function* () {
      const files = {
        "index.ts": Array.from(
          { length: 40 },
          (_, at) => `call("http://10.0.0.${at}:${port}");`,
        ).join("\n"),
      };
      const said = yield* warned(selfHost, files);
      expect(said).toHaveLength(privateAddressesNamed + 1);
      expect(said.at(-1)).toContain("at least 35 more private addresses");
      let read = 0;
      const hosts = {
        *[Symbol.iterator]() {
          for (; ; read += 1) yield `10.1.${read >> 8}.${read & 255}:${port}`;
        },
      } as unknown as ReadonlyArray<string>;
      const many = yield* privateAddressWarnings([account("Parcels", hosts)], {}, (asked) =>
        Effect.sync(() => refusedAddresses(selfHost, asked)),
      );
      expect(many).toHaveLength(privateAddressesNamed + 1);
      expect(read).toBeLessThanOrEqual(100);
    }),
  ),
  "a-failure-says-nothing": property({ port: Port }, ({ port }) =>
    Effect.gen(function* () {
      const files = { "index.ts": `const base = "http://10.1.2.3:${port}";` };
      const unreadable = { "index.ts": null as unknown as string };
      for (const check of [
        privateAddressWarnings([], files, () => Effect.fail("no answer")),
        privateAddressWarnings([], files, () => Effect.die("broken")),
        privateAddressWarnings([], unreadable, () =>
          Effect.succeed({ refused: [], canBeAllowed: true }),
        ),
      ])
        expect(yield* Effect.exit(check)).toEqual(Exit.succeed([]));
      const clock = yield* makeControlledClock(0);
      const unanswered = yield* Effect.raceFirst(
        privateAddressWarnings([], files, () => Effect.never).pipe(
          Effect.provideService(Clock.Clock, clock.clock),
        ),
        clock
          .sleeping(addressAnswerMs)
          .pipe(Effect.andThen(clock.advance(addressAnswerMs)), Effect.andThen(Effect.never)),
      );
      expect(unanswered).toEqual([]);
    }),
  ),
});
