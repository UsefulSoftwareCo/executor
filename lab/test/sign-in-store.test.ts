import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { signInStore } from "../src/implementation/sign-in-store.ts";
import declarations from "./sign-in-store.verifies.ts";

const platform = Schema.Literals(["linux", "darwin", "win32"]);
const arch = Schema.Literals(["x64", "arm64", "riscv64"]);
const command = Schema.Literals(["/usr/bin/node", "/opt/node/bin/node"]);
const args = Schema.Array(Schema.Literals(["scripts/journeys.ts", "--workers", "4", "--side"]));
const syscalls: Record<string, number> = { x64: 250, arm64: 219 };

tests(declarations, {
  "run-owns-keyring": property(
    { platform, arch, perl: Schema.Boolean, command, args },
    ({ platform, arch, perl, command, args }) =>
      Effect.sync(() => {
        const store = signInStore({ platform, arch, perl }, command, args);
        if (platform !== "linux") {
          expect(store).toEqual({ kind: "os" });
          return;
        }
        const syscall = syscalls[arch];
        if (syscall === undefined || !perl) {
          expect(store.kind).toBe("refused");
          if (store.kind === "refused")
            expect(store.missing).toContain(syscall === undefined ? arch : "perl");
          return;
        }
        expect(store.kind).toBe("run-keyring");
        if (store.kind !== "run-keyring") return;
        expect(store.command).toBe("perl");
        expect(store.args[0]).toBe("-e");
        expect(store.args[1]).toContain(`syscall(${syscall}, 1, 0)`);
        expect(store.args[1]).toMatch(/die .* if \$serial < 0;.*exec \{ \$ARGV\[0\] \} @ARGV/u);
        expect(store.args.slice(2)).toEqual([command, ...args]);
      }),
  ),
});
