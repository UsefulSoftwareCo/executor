#!/usr/bin/env node
// external: answers with the texts of `op` 2.44 and waits for approval as 1Password documents it; it reads state.json beside it and never uses the network.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StandInOpState } from "../contracts/one-password.ts";

const folder = dirname(fileURLToPath(import.meta.url));
const state = (): StandInOpState => JSON.parse(readFileSync(join(folder, "state.json"), "utf8"));
const args = process.argv.slice(2);
const flag = (name: string) =>
  args.find((each) => each.startsWith(`--${name}=`))?.slice(name.length + 3);
const token = process.env["OP_SERVICE_ACCOUNT_TOKEN"];
const words = args.filter((each) => !each.startsWith("-"));
const note = (entry: object) =>
  appendFileSync(join(folder, "commands.jsonl"), `${JSON.stringify(entry)}\n`);
const fail = (text: string, code = 1): never => {
  process.stderr.write(`[ERROR] 2026/12/30 12:00:00 ${text}\n`);
  process.exit(code);
};
const print = (text: string): never => {
  process.stdout.write(text);
  process.exit(0);
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

note({
  args,
  signIn: token !== undefined ? "service" : flag("account"),
  leaked: Object.keys(process.env).filter((name) =>
    /^(?:EXECUTOR_|OP_CONNECT|OP_SESSION)/u.test(name),
  ),
});
if (args[0] === "--version") print(`${state().version}\n`);

const vaults = () => {
  const now = state();
  if (token !== undefined) {
    const found = now.services.find((each) => each.token === token);
    return found === undefined
      ? fail("failed to DecodeSACredentials: illegal base64 data at input byte 4", 9)
      : now.vaults.filter(({ id }) => found.vaults.includes(id));
  }
  const account = flag("account");
  if (now.accounts.every(({ user_uuid, url }) => user_uuid !== account && url !== account)) {
    process.stderr.write("No accounts configured for use with 1Password CLI.\n");
    process.exit(1);
  }
  return now.vaults.filter((vault) => vault.account === account);
};
const approve = async () => {
  if (token !== undefined) return;
  for (;;) {
    const { app } = state();
    if (app === "locked")
      fail(
        "1Password app is locked. Please open 1Password, unlock it with your password, and then try again",
      );
    if (app === "closed")
      fail("connecting to desktop app: cannot connect to 1Password app, make sure it is running");
    const waiting = existsSync(join(folder, `asked-${process.pid}`));
    if (app === "approves-only-the-open-question" && waiting) return;
    if (app === "declines" || app === "approves-only-the-open-question") {
      note({ question: "declined" });
      fail("authorization prompt dismissed, please try again");
    }
    if (app === "unlocked") return;
    if (!waiting) {
      appendFileSync(join(folder, `asked-${process.pid}`), "");
      note({ question: "open" });
    }
    await pause(20);
  }
};
const read = (reference: string) => {
  const [vault, item, ...rest] = reference.slice("op://".length).split("/");
  const inVault = vaults().find(({ id, name }) => id === vault || name === vault);
  if (inVault === undefined)
    return fail(
      `could not read secret '${reference}': could not get item ${vault}/${item}: "${vault}" isn't a vault in this account. Specify the vault with its ID or name.`,
    );
  const found = inVault.items.find(({ id, title }) => id === item || title === item);
  if (found === undefined)
    return fail(
      `could not read secret '${reference}': could not get item ${vault}/${item}: "${item}" isn't an item in the "${vault}" vault. Specify the item with its UUID, name, or domain.`,
    );
  const field = found.fields.find(
    ({ id, label, section }) =>
      [id, label].includes(rest.at(-1) ?? "") && (rest.length === 1 || section?.id === rest[0]),
  );
  return field === undefined
    ? fail(
        `could not read secret '${reference}': item '${vault}/${item}' does not have a field '${rest.join("/")}'`,
      )
    : (field.value ?? "");
};

if (words[0] === "account" && words[1] === "list") print(JSON.stringify(state().accounts));
await approve();
if (words[0] === "vault" && words[1] === "list")
  print(JSON.stringify(vaults().map(({ id, name }) => ({ id, name }))));
if (words[0] === "item" && words[1] === "list") {
  const wanted = flag("vault");
  print(
    JSON.stringify(
      vaults()
        .filter(({ id }) => wanted === undefined || wanted === id)
        .flatMap(({ id, name, items }) =>
          items.map((item) => ({ id: item.id, title: item.title, vault: { id, name } })),
        ),
    ),
  );
}
if (words[0] === "item" && words[1] === "get") {
  const vault = vaults().find(({ id }) => id === flag("vault"));
  const item = vault?.items.find(({ id }) => id === words[2]);
  print(
    item === undefined
      ? fail(`"${words[2]}" isn't an item in the "${flag("vault")}" vault.`)
      : JSON.stringify({ id: item.id, title: item.title, fields: item.fields }),
  );
}
if (words[0] === "read") {
  const value = read(words[1] ?? "");
  print(args.includes("--no-newline") ? value : `${value}\n`);
}
if (words[0] === "inject")
  print(
    readFileSync(0, "utf8").replace(/\{\{ (op:\/\/[^}]+) \}\}/gu, (_all, reference: string) =>
      read(reference),
    ),
  );
fail(`unknown command "${words[0]}" for "op"`);
