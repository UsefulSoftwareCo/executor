import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { matchesGlob } from "node:path";
import { homebrewFormula } from "../src/implementation/publication.ts";
import declarations from "./homebrew-signing.verifies.ts";

tests(declarations, {
  "preserve-signed-libraries": property(
    {
      beta: Schema.Boolean,
      patch: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })),
      arch: Schema.Literals(["arm64", "x64"]),
    },
    ({ beta, patch, arch }) =>
      Effect.sync(() => {
        const version = `2.0.${patch}${beta ? "-beta.7" : ""}`;
        const sums = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]
          .map((target, i) => `${String(i).repeat(64)}  ./executor-${version}-${target}.tgz`)
          .join("\n");
        const { value, problems } = homebrewFormula(version, sums);
        expect(problems).toEqual([]);
        const [install, post, test] = (value ?? "").split(/  (?:def post_install|test do)\n/u);
        const pattern = /libraries = Dir\["([^"]+)"\]/u.exec(install ?? "")?.[1] ?? "";
        const keyring = `runtime/node_modules/@napi-rs/keyring-darwin-${arch}/keyring.darwin-${arch}.node`;
        expect(matchesGlob(keyring, pattern)).toBe(true);
        expect(matchesGlob("runtime/node_modules/@img/lib/libvips.42.dylib", pattern)).toBe(true);
        expect(matchesGlob("runtime/node_modules/@napi-rs/keyring/index.js", pattern)).toBe(false);
        const [stage, link] = (install ?? "").split('libexec.install Dir["*"]');
        expect(stage).toContain("def install\n    if OS.mac?");
        expect(stage).toContain(
          'system "/usr/bin/tar", "-cf", "signed-libraries.tar", *libraries\n      rm libraries\n    end',
        );
        expect(link).toContain('bin.install_symlink libexec/"executor"');
        expect(post).toContain('archive = libexec/"signed-libraries.tar"');
        expect(post).toContain("return unless OS.mac? && archive.exist?");
        expect(post).toContain('system "/usr/bin/tar", "-xf", archive, "-C", libexec');
        expect(post).toContain("rm archive");
        const binding = /keyring = libexec\.glob\("([^"]+)"\)/u.exec(test ?? "")?.[1] ?? "";
        expect(matchesGlob(keyring, binding)).toBe(true);
        expect(test).toContain('teams = [libexec/"executor", keyring].map');
        expect(test).toContain('system "/usr/bin/codesign", "--verify", "--strict", file');
        const team = /\[\/(\^TeamIdentifier=[^/]+)\/, 1\]/u.exec(test ?? "")?.[1] ?? "";
        const identity = new RegExp(team, "mu");
        expect(identity.exec("TeamIdentifier=ABC1234567")?.[1]).toBe("ABC1234567");
        expect(identity.test("TeamIdentifier=not set")).toBe(false);
        expect(test).toContain("refute_nil teams.first");
        expect(test).toContain("assert_equal teams.first, teams.last");
      }),
  ),
});
