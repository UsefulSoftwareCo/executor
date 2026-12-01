import { Effect } from "effect";
import { rememberedFormats } from "../../../../packages/apps-host/src/node/format-memo.ts";

const formats = rememberedFormats(3);
formats.remember("a.org.example", "apps-host");
formats.remember("b.org.example", "today");
formats.remember("c.org.example", "today");
const touched = formats.get("a.org.example");
formats.remember("d.org.example", "apps-host");
let clock = 0;
const timed = rememberedFormats(3, { forMs: 30_000, now: () => clock });
timed.remember("e.org.example", "apps-host");
clock = 29_999;
const beforeExpiry = timed.get("e.org.example") ?? null;
clock = 30_000;
const afterExpiry = timed.get("e.org.example") ?? null;
const sizeAfterExpiry = timed.size();
let reports = 0;
const report = () => Effect.sync(() => void reports++);
Effect.runSync(formats.reportOnce(report));
Effect.runSync(formats.reportOnce(report));

console.log(
  JSON.stringify({
    touched,
    size: formats.size(),
    oldestOut: formats.get("b.org.example") ?? null,
    keptRecent: formats.get("a.org.example") ?? null,
    newest: formats.get("d.org.example") ?? null,
    reports,
    beforeExpiry,
    afterExpiry,
    sizeAfterExpiry,
  }),
);
