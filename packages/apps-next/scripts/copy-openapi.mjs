import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "../apps/src");
const out = join(root, "src/internal/openapi/copied");
const entries = [
  "implementation/openapi.ts",
  "implementation/openapi-compile.ts",
  "implementation/openapi-document.ts",
];
const readOnlyBodiesAppsNextShows = [
  "          const json =\n            provider !== undefined || declares || refused ? yield* errorBody(response) : undefined;\n",
  "          const json = provider !== undefined || declares ? yield* errorBody(response) : undefined;\n",
];
const rewritten = {
  "@executor-js/telemetry": "telemetry.ts",
  "@executor-js/utils/url": "../url.ts",
};
const edits = {
  "implementation/swagger-client.ts": {
    imports: "",
    drop: 'import "../contracts/swagger-client.ts";\n',
    from: '// oxlint-disable-next-line executor/authored-code-through-adapter -- dynamic import\nexport const loadSwaggerClient = () => import("swagger-client").then((module) => module.default);',
    to: 'export const loadSwaggerClient = () =>\n  // oxlint-disable-next-line executor/authored-code-through-adapter -- dynamic import\n  import("swagger-client/es/execute/index.js").then(\n    (module) => ({ buildRequest: module.buildRequest }) as unknown as SwaggerClient,\n  );',
  },
  "implementation/openapi-request.ts": {
    imports: "",
    without: [
      "  ApiErrorRecovery,\n",
      "const bodyRecovery = Schema.decodeUnknownOption(Schema.Struct({ recovery: ApiErrorRecovery }));\n\n",
      "        const recovery = bodyRecovery(parsed.value);\n",
      "          ...(Option.isSome(recovery) ? { recovery: recovery.value.recovery } : {}),\n",
    ],
    replaced: [
      [
        'import {\n  OpenapiResponseError,\n  ApiErrorResponse,\n} from "../contracts/api-response-error.ts";',
        'import { OpenapiResponseError, ApiErrorResponse } from "../contracts/api-response-error.ts";',
      ],
      readOnlyBodiesAppsNextShows,
      ["const followsOtherOrigins: boolean = true;", "const followsOtherOrigins: boolean = false;"],
    ],
  },
  "implementation/openapi-document.ts": {
    imports: 'import { fromSchemaOpenApi3_1 } from "../../references.ts";\n',
    from: "const convert = JsonSchema.fromSchemaOpenApi3_1;",
    to: "const convert = fromSchemaOpenApi3_1;",
  },
};

const declaredInstead = new Set(["contracts/swagger-client.ts"]);
const files = new Map();
const visit = async (file) => {
  if (files.has(file)) return;
  const text = await readFile(file, "utf8");
  files.set(file, text);
  for (const match of text.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/gu)) {
    const specifier = match[1];
    if (!specifier.startsWith(".")) continue;
    const target = resolve(dirname(file), specifier);
    if (!declaredInstead.has(relative(source, target))) await visit(target);
  }
};
for (const entry of entries) await visit(join(source, entry));

const copies = new Map();
for (const [file, text] of files) {
  const target = join(out, relative(source, file));
  let copied = text;
  for (const [from, to] of Object.entries(rewritten)) {
    const local = relative(dirname(target), join(root, "src/internal/openapi", to));
    copied = copied.replaceAll(`"${from}"`, `"${local.startsWith(".") ? local : `./${local}`}"`);
  }
  for (const [name, edit] of Object.entries(edits))
    if (relative(source, file) === name) {
      for (const line of edit.without ?? []) {
        if (copied.split(line).length !== 2)
          throw new Error(
            `${name} no longer contains exactly once the line the copy leaves out: ${line}`,
          );
        copied = copied.replace(line, "");
      }
      const replaced = [
        ...(edit.from === undefined ? [] : [[edit.from, edit.to]]),
        ...(edit.replaced ?? []),
      ];
      for (const [from] of replaced)
        if (copied.split(from).length !== 2)
          throw new Error(
            `${name} no longer contains exactly once the text the copy replaces: ${from}`,
          );
      if (edit.drop !== undefined && !copied.includes(edit.drop))
        throw new Error(`${name} no longer contains the line the copy drops: ${edit.drop}`);
      let edited = edit.drop === undefined ? copied : copied.replace(edit.drop, "");
      for (const [from, to] of replaced) edited = edited.replace(from, () => to);
      copied = edit.imports + edited;
    }
  const unresolvable = /(?:from\s+|import\s*\(?\s*)["'](@executor-js\/[^"']+)["']/u.exec(copied);
  if (unresolvable !== null)
    throw new Error(
      `${relative(source, file)} imports ${unresolvable[1]}, which apps ships without; name its local module in \`rewritten\``,
    );
  copies.set(target, copied);
}

if (process.argv.includes("--check")) {
  const stale = [];
  for (const [target, text] of copies) {
    const present = await readFile(target, "utf8").catch(() => undefined);
    if (present !== text) stale.push(relative(root, target));
  }
  for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
    const present = join(entry.parentPath, entry.name);
    if (entry.isFile() && !copies.has(present)) stale.push(relative(root, present));
  }
  if (stale.length > 0) {
    console.error(
      `The OpenAPI copy is out of date; run bun run copy-openapi:\n${stale.join("\n")}`,
    );
    process.exit(1);
  }
  console.log(`The OpenAPI copy matches packages/apps (${copies.size} files)`);
} else {
  await rm(out, { recursive: true, force: true });
  for (const [target, text] of copies) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  console.log(`Copied ${copies.size} files into ${relative(root, out)}`);
}
