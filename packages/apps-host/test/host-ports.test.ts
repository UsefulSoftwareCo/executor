import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  addressesNamed,
  hostPortCharacters,
  hostsCompared,
  unlistedPorts,
} from "../src/node/host-ports.ts";
import declarations from "./host-ports.verifies.ts";

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 65_535 }));
const Host = Schema.Literals([
  "127.0.0.1",
  "localhost",
  "api.example.com",
  "depot.internal",
  "[2001:db8::1]",
]);
const Scheme = Schema.Literals(["http", "https"]);
const account = (name: string, hosts: ReadonlyArray<string>) => ({
  name: name.toLowerCase(),
  owner: "user" as const,
  provider: { name, auth: {}, hosts },
});

tests(declarations, {
  "a-host-without-its-port-is-named": property(
    { host: Host, port: Port, scheme: Scheme },
    ({ host, port, scheme }) =>
      Effect.sync(() => {
        const address = `${host}:${port}`;
        const line = `const base = "${scheme}://${address}/v1";`;
        const code = { "src/index.ts": `\n${line}\n${line}` };
        const said = unlistedPorts([account("Parcels", ["other.example.com", host])], code);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`src/index.ts names ${address}`);
        expect(said[0]).toContain("“Parcels”");
        expect(said[0]).toContain(`hosts: ["other.example.com", "${host}", "${address}"]`);

        const quiet = (hosts: ReadonlyArray<string>, files: Readonly<Record<string, string>>) =>
          expect(unlistedPorts([account("Parcels", hosts)], files)).toEqual([]);
        quiet([address], code);
        quiet([host, address], code);
        quiet(["another.example.com"], code);
        quiet([host], { "index.ts": `/*\n${line}\n*/\nrun();` });
        quiet([host], { "index.ts": `/* one */ /*\n  see\n${line}\n*/` });
        expect(
          unlistedPorts([account("Parcels", [host])], {
            "index.ts": `/* one\n*/\nconst accept = "*/*";\n${line}`,
          }),
        ).toHaveLength(1);
        quiet([], code);
        quiet([host], { "index.ts": `const base = "https://${host}/v1";` });
        quiet([host], { "index.ts": `const base = "https://${host}:443/v1";` });
        quiet([host], { "index.ts": `// ${line}\n/** ${line}\n * ${line} */\nrun(); // ${line}` });
        quiet([host], { "index.test.ts": line, "ui/page.tsx": line, "README.md": line });
        quiet([host], { "index.ts": line, "large.ts": " ".repeat(hostPortCharacters) });
        const below = { "index.ts": `const base = "${scheme}://api.example.com:${port}";` };
        expect(unlistedPorts([account("Parcels", ["*.example.com"])], below)[0]).toContain(
          `hosts: ["*.example.com", "api.example.com:${port}"]`,
        );
        quiet(["*.example.com", `*.example.com:${port}`], below);
        quiet(["*.com"], below);
        expect(
          unlistedPorts([account("Parcels", [host]), account("Depot", [address])], code),
        ).toEqual([]);
      }),
  ),
  "many-addresses-stay-one-answer": property(
    {
      more: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5_000 })),
      long: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
    },
    ({ more, long }) =>
      Effect.sync(() => {
        const text = Array.from(
          { length: addressesNamed + more },
          (_, index) => `const a${index} = "https://h${index}.example.com:8443";`,
        ).join("\n");
        const hosts = ["*.example.com", ...Array.from({ length: 90 }, (_, n) => `host-${n}.test`)];
        const said = unlistedPorts([account("P".repeat(long), hosts)], {
          [`${"d/".repeat(long)}index.ts`]: text,
        });
        expect(said).toHaveLength(addressesNamed + 1);
        expect(said[0]).toContain('add "h0.example.com:8443", "h1.example.com:8443"');
        expect(said.at(-1)).toMatch(/at least \d+ more address/u);
        expect(said.join("").length).toBeLessThan(6_000);
        const two = unlistedPorts([account("Parcels", ["127.0.0.1"])], {
          "index.ts": `const a = "http://127.0.0.1:81"; const b = "http://127.0.0.1:82";`,
        });
        for (const each of two)
          expect(each).toContain('hosts: ["127.0.0.1", "127.0.0.1:81", "127.0.0.1:82"]');
      }),
  ),
  "the-comparison-has-a-limit": property(
    {
      shape: Schema.Literals(["many hosts", "a long host", "many addresses", "comments"]),
      more: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_000 })),
    },
    ({ shape, more }) =>
      Effect.sync(() => {
        const line = 'const a = "http://127.0.0.1:81";';
        const others = (count: number) =>
          Array.from({ length: count }, (_, index) => `host-${index}.test`);
        const read = (hosts: ReadonlyArray<string>, text: string) =>
          unlistedPorts([account("Parcels", ["127.0.0.1", ...hosts])], { "index.ts": text }).length;
        const addresses = (count: number) =>
          Array.from({ length: count }, (_, index) => `"http://a${index}:81"`).join(" ");
        const comments = (count: number) => `/* ${'"http://127.0.0.1:81" '.repeat(count)} */`;
        const [within, past] = {
          "many hosts": [
            read(others(hostsCompared - 1), line),
            read(others(hostsCompared + more), line),
          ],
          "a long host": [read(["a".repeat(260)], line), read(["a".repeat(261 + more)], line)],
          "many addresses": [
            read([], `${addresses(499)}\n${line}`),
            read([], `${addresses(500 + more)}\n${line}`),
          ],
          comments: [
            read([], `${comments(4_999)}\n${line}`),
            read([], `${comments(5_000 + more)}\n${line}`),
          ],
        }[shape];
        expect([within, past]).toEqual([1, 0]);
      }),
  ),
  "a-failure-says-nothing": property({ host: Host }, ({ host }) =>
    Effect.sync(() => {
      const failing = Object.defineProperty({}, "index.ts", {
        enumerable: true,
        get: () => {
          throw new Error("The file failed.");
        },
      });
      expect(unlistedPorts([account("Parcels", [host])], failing)).toEqual([]);
      expect(unlistedPorts(undefined as never, { "index.ts": "" })).toEqual([]);
    }),
  ),
});
