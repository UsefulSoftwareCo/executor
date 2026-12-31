import { Effect, Schema } from "effect";
import {
  LocalCommand,
  localCommandSecretHeader,
  localCommandSecrets,
  localCommandsHost,
  localCommandsOrigin,
} from "@executor-js/sdk/core";
import { TemplateError } from "../contracts/templates.ts";
import { appsPeerVersion, packageFile, sourceFiles } from "./files.ts";

const callTimeoutMs = 300_000;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const approval = `(tool) => (toolAnnotations(tool)?.destructiveHint === true ? always() : undefined)`;

const headerOf = (secret: string) => `${localCommandSecretHeader}${secret.toLowerCase()}`;

const commandFile = (name: string, command: LocalCommand, secrets: ReadonlyArray<string>) =>
  `${secrets.length === 0 ? "" : `import { defineProvider, header, object, secrets, string } from "apps"\n\n`}/**
 * The command Executor runs on this computer to start the MCP server. Never write a secret here:
 * name it as { "secret": "NAME" }, and its value comes from the account linked to this app.
 */
export const command = ${json(command)}

export const url = ${JSON.stringify(`${localCommandsOrigin}/mcp?command=`)} + encodeURIComponent(JSON.stringify(command))
${
  secrets.length === 0
    ? ""
    : `
export const provider = defineProvider({
  name: ${JSON.stringify(name)},
  hosts: [${JSON.stringify(localCommandsHost)}],
  auth: {
    secrets: secrets({
      label: "Secrets",
      guide: "Executor stores these values encrypted and gives them to this app's command when it starts it on this computer.",
      fields: object({ ${secrets.map((secret) => `${secret}: string({ title: ${JSON.stringify(secret)}, minLength: 1 })`).join(", ")} }),
      // Each secret may be sent only in its own header, which only this app's command receives.
      request: (fields) => [
${secrets.map((secret) => `        header(${JSON.stringify(headerOf(secret))}, fields.${secret}),`).join("\n")}
      ],
    }),
  },
})

/** Hands one account's secrets to the command. */
export const headers = (account: { readonly fields: { ${secrets.map((secret) => `readonly ${secret}: string`).join("; ")} } }) => ({
${secrets.map((secret) => `  ${JSON.stringify(headerOf(secret))}: account.fields.${secret},`).join("\n")}
})
`
}`;

const indexFile = (secrets: boolean) =>
  secrets
    ? `import { accountRouter, defineApp, toolAnnotations, withApprovals } from "apps"
import { mcpRouter } from "apps/mcp"
import { always } from "apps/operations/approval"
import { headers, provider, url } from "./command.ts"

export default defineApp({ user: { accounts: { service: provider.many() } } }, async ({ user, signal, cache }) => ({
  tools: await accountRouter(user?.accounts.service ?? [], async (account) =>
    // Ask before running tools the server marks destructive. Edit this rule to change which tools need approval.
    withApprovals(
      await mcpRouter({ url, account, cache, headers: headers(account), signal, timeoutMs: ${callTimeoutMs} }),
      ${approval},
    ), { signal }),
}))
`
    : `import { defineApp, toolAnnotations, withApprovals } from "apps"
import { mcpRouter } from "apps/mcp"
import { always } from "apps/operations/approval"
import { url } from "./command.ts"

export default defineApp({}, async ({ signal, cache }) => ({
  // Ask before running tools the server marks destructive. Edit this rule to change which tools need approval.
  tools: withApprovals(
    await mcpRouter({ url, cache, signal, timeoutMs: ${callTimeoutMs} }),
    ${approval},
  ),
}))
`;

export const generateLocalCommandSource = (name: string, input: LocalCommand) =>
  Effect.gen(function* () {
    const command = yield* Schema.decodeUnknownEffect(LocalCommand)(input).pipe(
      Effect.mapError(
        (error) => new TemplateError({ code: "source_generation", reason: error.message }),
      ),
    );
    const secrets = localCommandSecrets(command);
    return {
      files: yield* sourceFiles([
        { path: "index.ts", content: indexFile(secrets.length > 0) },
        { path: "command.ts", content: commandFile(name, command, secrets) },
        packageFile(name, {
          "@modelcontextprotocol/sdk": appsPeerVersion("@modelcontextprotocol/sdk"),
        }),
      ]),
    };
  });
