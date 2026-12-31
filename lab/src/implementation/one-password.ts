import { chmod, copyFile, mkdtemp, readFile, rename, rm, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import type { StandInOpCommand, StandInOpState } from "../contracts/one-password.ts";

const script = fileURLToPath(new URL("./stand-in-op.mts", import.meta.url));

const text = (id: string, label: string, value: string, type = "CONCEALED") => ({
  id,
  type,
  label,
  value,
});

export const standInOpState = (values: {
  readonly key: string;
  readonly other: string;
}): StandInOpState => ({
  version: "2.44.0",
  app: "unlocked",
  accounts: [
    { url: "acme.1password.com", email: "sam@acme.test", user_uuid: "USERACME00000000000000WORK" },
    { url: "my.1password.com", email: "sam@home.test", user_uuid: "USERHOME00000000000000HOME" },
  ],
  services: [{ token: "ops_stand-in-token", vaults: ["vaultservers00000000000000"] }],
  vaults: [
    {
      id: "vaultwork00000000000000000",
      name: "Work",
      account: "USERACME00000000000000WORK",
      items: [
        {
          id: "itemnotebook00000000000000",
          title: "Notebook service",
          fields: [
            text("username", "username", "sam", "STRING"),
            text("credential", "token", values.key),
            text("otp", "one-time password", "otpauth://totp/x", "OTP"),
            { id: "notesPlain", type: "STRING", label: "notesPlain" },
          ],
        },
        {
          id: "itembank000000000000000000",
          title: "Bank",
          fields: [text("password", "password", values.other)],
        },
      ],
    },
    {
      id: "vaulthome00000000000000000",
      name: "Home",
      account: "USERHOME00000000000000HOME",
      items: [
        {
          id: "itemrouter0000000000000000",
          title: "Router",
          fields: [text("password", "password", values.other)],
        },
      ],
    },
    {
      id: "vaultservers00000000000000",
      name: "Servers",
      account: "",
      items: [
        {
          id: "itemdeploy0000000000000000",
          title: "Deploy key",
          fields: [text("credential", "credential", values.key)],
        },
      ],
    },
  ],
});

export const standInOp = (initial: StandInOpState) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "executor-lab-op-"))),
      (created) => Effect.promise(() => rm(created, { recursive: true, force: true })),
    );
    const path = join(directory, "op.mts");
    let current = initial;
    const write = () =>
      Effect.promise(async () => {
        await writeFile(join(directory, "state.next.json"), JSON.stringify(current));
        await rename(join(directory, "state.next.json"), join(directory, "state.json"));
      });
    yield* write();
    yield* Effect.promise(async () => {
      await writeFile(join(directory, "commands.jsonl"), "");
      await copyFile(script, path);
      await chmod(path, 0o755);
    });
    const commands = Effect.promise(async () =>
      (await readFile(join(directory, "commands.jsonl"), "utf8"))
        .split("\n")
        .flatMap((line): ReadonlyArray<StandInOpCommand> =>
          line === "" ? [] : [JSON.parse(line)],
        ),
    );
    const open = Effect.map(commands, (all) => all.some(({ question }) => question !== undefined));
    const away = join(directory, "op.away.mts");
    return {
      path,
      commands,
      uninstall: Effect.promise(() => rename(path, away)),
      install: Effect.promise(() => rename(away, path)),
      asked: Effect.promise(async (signal) => {
        const changes = watch(directory, { signal });
        if (await Effect.runPromise(open)) return;
        for await (const _change of changes) if (await Effect.runPromise(open)) return;
      }),
      questions: Effect.map(
        commands,
        (all) => all.filter(({ question }) => question !== undefined).length,
      ),
      change: (next: (state: StandInOpState) => StandInOpState) =>
        Effect.suspend(() => {
          current = next(current);
          return write();
        }),
      setValue: (item: string, field: string, value: string) =>
        Effect.suspend(() => {
          current = {
            ...current,
            vaults: current.vaults.map((vault) => ({
              ...vault,
              items: vault.items.map((each) =>
                each.id === item
                  ? {
                      ...each,
                      fields: each.fields.map((one) =>
                        one.id === field ? { ...one, value } : one,
                      ),
                    }
                  : each,
              ),
            })),
          };
          return write();
        }),
    };
  });
export type StandInOp = Effect.Success<ReturnType<typeof standInOp>>;
