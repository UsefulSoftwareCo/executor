import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [operation, keyHex, identity, input] = process.argv.slice(2);
if (
  (operation !== "encrypt" && operation !== "decrypt") ||
  keyHex === undefined ||
  identity === undefined ||
  input === undefined
)
  throw new Error(
    "usage: settings-cipher.ts encrypt|decrypt <key hex> <identity> <value|stored hex>",
  );

const out = mkdtempSync(path.join(tmpdir(), "settings-cipher-"));
try {
  const entry = path.join(out, "entry.ts");
  await build({
    stdin: {
      contents: `export { makeSettingsCipher } from ${JSON.stringify(path.join(here, "../src/node/settings-cipher.ts"))};
export { Cause, Effect, Redacted } from "effect";
export { Hex } from "effect/encoding";`,
      resolveDir: here,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2023",
    outfile: entry.replace(/\.ts$/u, ".js"),
    logLevel: "silent",
  });
  const bundle = await import(pathToFileURL(entry.replace(/\.ts$/u, ".js")).href);
  const { Cause, Effect, Hex, Redacted, makeSettingsCipher } = bundle;
  const cipher = makeSettingsCipher(Redacted.make(keyHex));
  const program =
    operation === "encrypt"
      ? Effect.map(cipher.encrypt(identity, input), Hex.encode)
      : Effect.flatMap(Effect.fromResult(Hex.decode(input)), (stored: Uint8Array) =>
          Effect.map(cipher.decrypt(identity, stored), (value: string) =>
            Hex.encode(new TextEncoder().encode(value)),
          ),
        );
  const exit = await Effect.runPromiseExit(program);
  process.stdout.write(
    JSON.stringify(
      exit._tag === "Success"
        ? { ok: true, hex: exit.value }
        : { ok: false, error: Cause.pretty(exit.cause) },
    ),
  );
} finally {
  rmSync(out, { recursive: true, force: true });
}
