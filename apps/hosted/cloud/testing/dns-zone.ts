import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { apiTokenCredentials } from "@distilled.cloud/cloudflare/Credentials";
import { Schema } from "effect";

const suffix = "apps.example.test";

export const wildcard = (slug: string) => `*.${slug}.${suffix}`;

const NewRecord = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  content: Schema.String,
  proxied: Schema.Boolean,
  ttl: Schema.Number,
  comment: Schema.String,
});

const Batch = Schema.fromJsonString(
  Schema.Struct({
    posts: Schema.optional(Schema.Array(NewRecord)),
    deletes: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
);

const answer = (result: unknown, resultInfo?: unknown) =>
  Response.json({ success: true, errors: [], messages: [], result, result_info: resultInfo });

export const makeDnsZone = () => {
  const records = new Map<string, typeof NewRecord.Type & { readonly id: string }>();
  const seen = { lists: 0, created: 0, deleted: 0 };
  let last = 0;
  const add = (record: typeof NewRecord.Type) => {
    const id = (++last).toString(16).padStart(32, "0");
    const saved = { ...record, id };
    records.set(id, saved);
    return saved;
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "GET") {
      seen.lists++;
      const all = Array.from(records.values());
      return answer(all, { page: 1, per_page: 5_000, count: all.length, total_pages: 1 });
    }
    const { posts = [], deletes = [] } = Schema.decodeUnknownSync(Batch)(await request.text());
    seen.created += posts.length;
    seen.deleted += deletes.length;
    for (const { id } of deletes) records.delete(id);
    return answer({ posts: posts.map(add), deletes });
  };
  return {
    add,
    fetch,
    seen,
    names: () => Array.from(records.values(), ({ name }) => name).sort(),
    settings: {
      accountId: "account",
      zoneId: "zone",
      zoneName: suffix,
      suffix,
      credentials: apiTokenCredentials({ apiToken: "token" }),
    },
  };
};

export const makeObjectStorage = () => {
  const rows = new Map<string, unknown>();
  const storage = {
    list: async ({ prefix }: { readonly prefix: string }) =>
      new Map(Array.from(structuredClone(rows)).filter(([key]) => key.startsWith(prefix))),
    get: async (key: string) => structuredClone(rows.get(key)),
    put: async (key: string, value: unknown) => {
      rows.set(key, structuredClone(value));
    },
    delete: async (key: string) => rows.delete(key),
  };
  return storage as unknown as DurableObjectStorage;
};
