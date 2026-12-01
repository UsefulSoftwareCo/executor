import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const oldKey = (instanceKey: string) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(instanceKey, "hex"),
      Buffer.alloc(0),
      "executor apps-host settings",
      32,
    ),
  );

const oldEncrypt = (instanceKey: string, identity: string, value: string) => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", oldKey(instanceKey), nonce);
  cipher.setAAD(Buffer.from(identity));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return new Uint8Array(Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), body]));
};

const oldDecrypt = (instanceKey: string, identity: string, stored: Uint8Array) => {
  const bytes = Buffer.from(stored);
  const decipher = createDecipheriv("aes-256-gcm", oldKey(instanceKey), bytes.subarray(1, 13));
  decipher.setAAD(Buffer.from(identity));
  decipher.setAuthTag(bytes.subarray(13, 29));
  return Buffer.concat([decipher.update(bytes.subarray(29)), decipher.final()]).toString("utf8");
};

const values = [
  "sk_test_value",
  "",
  "\uFEFFstarts with a byte order mark",
  "naïve 🔑 値",
  "x".repeat(5000),
];

layer(NodeServices.layer)("Settings cipher", (it) => {
  const Answer = Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ ok: Schema.Literal(true), hex: Schema.String }),
      Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
    ]),
  );
  const cipher = (operation: "encrypt" | "decrypt", key: string, identity: string, input: string) =>
    Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
      spawner.string(
        ChildProcess.make("node", [
          "packages/apps-host/testing/settings-cipher.ts",
          operation,
          key,
          identity,
          input,
        ]),
      ),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Answer)));
  const succeeded = (answer: typeof Answer.Type) => {
    expect(answer.ok).toBe(true);
    return answer.ok ? answer.hex : "";
  };

  it.effect("reads a setting the node:crypto version wrote, and writes one it can read", () =>
    Effect.gen(function* () {
      const key = randomBytes(32).toString("hex");
      for (const value of values) {
        const identity = "setting:app_1:STRIPE_SECRET";
        const written = Buffer.from(oldEncrypt(key, identity, value)).toString("hex");
        const read = succeeded(yield* cipher("decrypt", key, identity, written));
        expect(Buffer.from(read, "hex").toString("utf8")).toBe(value);
        const rewritten = succeeded(yield* cipher("encrypt", key, identity, value));
        expect(rewritten.slice(0, 2)).toBe("01");
        expect(rewritten.length).toBe(written.length);
        expect(oldDecrypt(key, identity, Buffer.from(rewritten, "hex"))).toBe(value);
      }
    }),
  );

  it.effect("refuses a setting stored under another setting's name or another instance key", () =>
    Effect.gen(function* () {
      const key = randomBytes(32).toString("hex");
      const written = Buffer.from(oldEncrypt(key, "setting:app_1:A", "value")).toString("hex");
      expect(yield* cipher("decrypt", key, "setting:app_1:B", written)).toMatchObject({
        ok: false,
      });
      const otherKey = randomBytes(32).toString("hex");
      expect(yield* cipher("decrypt", otherKey, "setting:app_1:A", written)).toMatchObject({
        ok: false,
      });
    }),
  );

  it.effect("refuses an instance key that is not hex without repeating it, and a cut value", () =>
    Effect.gen(function* () {
      const notHex = `not-hex-${randomBytes(8).toString("hex")}`;
      const refused = yield* cipher("encrypt", notHex, "setting:app_1:A", "value");
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused)).not.toContain(notHex);
      const key = randomBytes(32).toString("hex");
      expect(yield* cipher("decrypt", key, "setting:app_1:A", "01")).toMatchObject({ ok: false });
      const written = Buffer.from(oldEncrypt(key, "setting:app_1:A", "value"));
      written[0] = 2;
      expect(
        yield* cipher("decrypt", key, "setting:app_1:A", written.toString("hex")),
      ).toMatchObject({ ok: false });
    }),
  );
});
