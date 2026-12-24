import type { CliDriver } from "@executor-js/lab";
import { Effect } from "effect";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

const index = `import { defineApp, object, query, router } from "apps";

const read = query(
  { description: "Read every word and its meaning", input: object({}) },
  async () => ({
    meanings: JSON.parse(
      '{"constructor":"A builder","prototype":"A first version","__proto__":"Greek for first","draft":"An early text"}',
    ),
  }),
);

export default defineApp({}, { tools: router({ read }) });
`;

export const addGlossary = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Glossary",
      deploy: true,
      files: {
        "index.ts": index,
        "package.json": `${JSON.stringify({ name: "glossary", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });
