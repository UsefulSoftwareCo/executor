import type { InteractionRecords } from "@executor-js/mcp";
import type * as Cloudflare from "alchemy/Cloudflare";
import { Duration } from "effect";
import { mcpInteractionStore } from "../src/infrastructure/mcp-interaction-store.ts";

const named = (id: string) => id as Parameters<InteractionRecords["issued"]>[0];
const waits = Duration.toMillis("15 minutes");

export const approvalStore = () => {
  const values = new Map<string, unknown>();
  const kv = {
    get: (name: string) => values.get(name),
    put: (name: string, value: unknown) => void values.set(name, value),
    delete: (name: string) => values.delete(name),
    list: ({ prefix }: { readonly prefix: string }) =>
      Array.from(values)
        .filter(([name]) => name.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1)),
  } as unknown as Cloudflare.DurableObjectStorage["kv"];
  let at = 1_000_000_000_000;
  const store = mcpInteractionStore(kv, () => at);
  return {
    pass: (ms: number) => void (at += ms),
    answeredByAnEarlierVersion: (id: string) =>
      kv.put(`mcp-request:${id}`, { caller: "ada", expiresAt: at + waits, end: "answered" }),
    issue: (id: string) => store.issued(named(id), "ada", at + waits),
    answer: (id: string) => store.ended(named(id), "answered"),
    read: (id: string) => store.read(named(id)),
  };
};
