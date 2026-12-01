import { Effect, FileSystem, Schema } from "effect";

const Handed = Schema.Struct({
  message: Schema.Tuple([
    Schema.Literal("A shipped vendor set was added to this instance's store"),
    Schema.Struct({ key: Schema.String }),
  ]),
});

const built = /\[apps-host build\] vendor set ([0-9a-f]{64}) stored; done/u;
const chosen = /\[apps-host build\] vendor set ([0-9a-f]{64}) chosen/u;
const building = "[apps-host build] vendor set built";

export class PreparedVendorSetUnused extends Schema.TaggedError<PreparedVendorSetUnused>()(
  "PreparedVendorSetUnused",
  { message: Schema.String },
) {}

export const preparedVendorSetUsed = (log: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = process.env.E2E_APPS_HOST_SHIPPED_VENDOR;
    if (folder === undefined || !(yield* fs.exists(folder)) || !(yield* fs.exists(log))) return;
    const prepared = new Set(
      (yield* fs.readDirectory(folder)).flatMap(
        (name) => /^([0-9a-f]{64})\.json$/u.exec(name)?.[1] ?? [],
      ),
    );
    const handed = new Set<string>();
    let chosenKey: string | undefined;
    for (const line of (yield* fs.readFileString(log)).split("\n")) {
      const set = Schema.decodeUnknownOption(Schema.fromJsonString(Handed))(line);
      if (set._tag === "Some") handed.add(set.value.message[1].key);
      chosenKey = chosen.exec(line)?.[1] ?? chosenKey;
      const own =
        built.exec(line)?.[1] ??
        (line.includes(building) ? (chosenKey ?? "(the key its build chose)") : undefined);
      if (own === undefined || handed.has(own)) continue;
      const harnessSets = [...handed].filter((key) => prepared.has(key));
      if (harnessSets.length > 0)
        return yield* new PreparedVendorSetUnused({
          message: `This scenario's server was handed the prepared vendor set ${harnessSets.join(", ")} and built ${own} itself: the prepared set's key is not the one its builds choose, so every scenario pays the first build again. Rebuild the set with bun run e2e:prepare, or find what makes the keys differ.`,
        });
    }
  });
