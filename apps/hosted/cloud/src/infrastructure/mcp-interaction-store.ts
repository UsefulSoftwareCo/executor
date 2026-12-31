import type { InteractionEnd, InteractionRecords } from "@executor-js/mcp";
import type * as Cloudflare from "alchemy/Cloudflare";
import { Duration, Schema } from "effect";

const prefix = "mcp-request:";
const retention = Duration.toMillis(Duration.days(1));
const kept = 4_096;
const prunedEvery = 256;

const IssuedRecord = Schema.Struct({
  caller: Schema.String,
  expiresAt: Schema.Number,
  end: Schema.optionalKey(Schema.Literals(["answered", "expired", "ended"])),
  endedAt: Schema.optionalKey(Schema.Number),
});
const endOf = ({ end, endedAt, expiresAt }: typeof IssuedRecord.Type) =>
  endedAt ?? (end === undefined ? expiresAt : expiresAt - retention);
const decodeRecord = Schema.decodeUnknownOption(IssuedRecord);

export const mcpInteractionStore = (
  kv: Cloudflare.DurableObjectStorage["kv"],
  now: () => number,
): InteractionRecords => {
  const key = (id: string) => `${prefix}${id}`;
  const read = (id: string) => {
    const record = decodeRecord(kv.get(key(id)));
    if (record._tag === "None") return undefined;
    if (now() - record.value.expiresAt <= retention) return record.value;
    kv.delete(key(id));
    return undefined;
  };
  let sincePruned = prunedEvery;
  let lastEnded = 0;
  const prune = () => {
    const at = now();
    const over: Array<{ readonly name: string; readonly endedAt: number }> = [];
    for (const [name, value] of Array.from(kv.list({ prefix }))) {
      const record = decodeRecord(value);
      if (record._tag === "None" || at - record.value.expiresAt > retention) kv.delete(name);
      else if (record.value.end !== undefined || record.value.expiresAt <= at)
        over.push({ name, endedAt: endOf(record.value) });
    }
    over.sort((a, b) => b.endedAt - a.endedAt);
    for (const { name } of over.slice(kept)) kv.delete(name);
    sincePruned = 0;
  };
  const step = (work: () => void) => {
    try {
      work();
    } catch {}
  };
  return {
    issued: (id, caller, expiresAt) =>
      step(() => {
        kv.put(key(id), { caller, expiresAt });
        sincePruned += 1;
        if (sincePruned >= prunedEvery) prune();
      }),
    ended: (id, end: InteractionEnd) =>
      step(() => {
        const record = read(id);
        if (record === undefined || record.end !== undefined) return;
        lastEnded = Math.max(now(), lastEnded + 1);
        kv.put(key(id), { ...record, end, endedAt: lastEnded });
      }),
    read: (id) => {
      try {
        return read(id);
      } catch {
        return undefined;
      }
    },
  };
};
