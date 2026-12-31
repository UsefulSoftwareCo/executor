import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { LocalCommand, secretsInTheYes, StorageError } from "@executor-js/sdk/core";
import { Deferred, Effect, FileSystem, Option, Path, Redacted, Schema, Semaphore } from "effect";
import { CommandQuestionGone, commandQuestionWaitMillis } from "../contracts/local-commands.ts";
import { writeAtomically } from "./atomic-file.ts";

const Entry = Schema.Struct({
  command: LocalCommand,
  secrets: Schema.Array(Schema.String),
  answer: Schema.Literals(["allowed", "refused"]),
  from: Schema.Literals(["person", "executor-1"]),
  signature: Schema.String,
});
type Entry = typeof Entry.Type;
const Records = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeEntry = Schema.decodeUnknownOption(Entry);
const file = "local-commands.json";
const keptFingerprints = 32;

interface Asked {
  readonly id: string;
  readonly app: string;
  readonly command: LocalCommand;
  readonly secrets: string | null;
}

const canonical = (command: LocalCommand) =>
  JSON.stringify([
    command.command,
    command.args,
    command.cwd ?? null,
    Object.entries(command.env).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  ]);

const refusedText =
  "The person at this computer refused this command, so it did not run. Executor won't ask them again for it. If they change their mind, they can run `executor local-commands` in a terminal themselves. You can't answer for them.";
const waitingText = (window: boolean) =>
  `This command has not run. The person at this computer must allow it first: ask them to ${
    window
      ? "answer in the window Executor opened, or to run `executor local-commands` in a terminal"
      : "run `executor local-commands` in a terminal, or to open the Executor desktop app"
  }. You can't answer for them. Try again after they have answered.`;

export const commandApprovals = (options: {
  readonly directory: string;
  readonly platform: string;
  readonly encryptionKey: Redacted.Redacted<string>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const destination = path.join(options.directory, file);
    const key = createHmac("sha256", Buffer.from(Redacted.value(options.encryptionKey), "hex"))
      .update("executor local commands")
      .digest();
    const seal = (...parts: ReadonlyArray<unknown>) =>
      createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    const signed = (app: string, entry: Omit<Entry, "signature">) =>
      seal("record", app, canonical(entry.command), entry.secrets, entry.answer, entry.from);
    const genuine = (app: string, entry: Entry) => {
      const expected = Buffer.from(signed(app, entry));
      const given = Buffer.from(entry.signature);
      return expected.length === given.length && timingSafeEqual(expected, given);
    };
    const fingerprint = (command: LocalCommand, secrets: ReadonlyMap<string, string>) => {
      const names = secretsInTheYes(command);
      return names.length === 0
        ? null
        : seal(
            "secrets",
            names.map((name) => [name, secrets.get(name) ?? ""]),
          );
    };

    const stored = yield* fs.readFileString(destination).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Records)),
      Effect.orElseSucceed((): Readonly<Record<string, unknown>> => ({})),
    );
    const records = new Map<string, Entry>();
    for (const [app, value] of Object.entries(stored)) {
      const entry = Option.getOrUndefined(decodeEntry(value));
      if (entry !== undefined && genuine(app, entry)) records.set(app, entry);
    }
    const waiting = new Map<string, Asked>();
    const lock = yield* Semaphore.make(1);
    let arrival = yield* Deferred.make<void>();
    let windows = 0;

    const write = (next: ReadonlyMap<string, Entry>) =>
      Schema.encodeEffect(Schema.Record(Schema.String, Entry))(Object.fromEntries(next)).pipe(
        Effect.flatMap((encoded) =>
          writeAtomically(
            options.platform,
            options.directory,
            destination,
            `${JSON.stringify(encoded, null, 2)}\n`,
          ),
        ),
        Effect.mapError(() => new StorageError()),
        Effect.provideContext(services),
      );
    const change = (app: string, entry: Entry | undefined) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const next = new Map(records);
          if (entry === undefined) next.delete(app);
          else next.set(app, entry);
          yield* write(next);
          if (entry === undefined) records.delete(app);
          else records.set(app, entry);
        }),
      );
    const covers = (known: Entry, command: LocalCommand, secrets: string | null) =>
      canonical(known.command) === canonical(command) &&
      (known.answer === "refused" || secrets === null || known.secrets.includes(secrets));
    const save = (
      app: string,
      command: LocalCommand,
      secrets: string | null,
      answer: Entry["answer"],
      from: Entry["from"],
    ) =>
      Effect.suspend(() => {
        const known = records.get(app);
        const earlier =
          known !== undefined &&
          known.answer === answer &&
          canonical(known.command) === canonical(command)
            ? known.secrets.filter((value) => value !== secrets)
            : [];
        const entry = {
          command,
          secrets: [...earlier, ...(secrets === null ? [] : [secrets])].slice(-keptFingerprints),
          answer,
          from,
        };
        return change(app, { ...entry, signature: signed(app, entry) });
      });

    const identify = (app: string, command: LocalCommand, secrets: string | null): Asked => ({
      id: createHash("sha256")
        .update(JSON.stringify([app, canonical(command), secrets]))
        .digest("hex"),
      app,
      command,
      secrets,
    });

    const check = (app: string, command: LocalCommand, values: ReadonlyMap<string, string>) =>
      Effect.gen(function* () {
        const asked = identify(app, command, fingerprint(command, values));
        const known = records.get(app);
        if (known !== undefined && covers(known, command, asked.secrets)) {
          waiting.delete(app);
          return known.answer === "allowed" ? {} : { refused: refusedText };
        }
        if (waiting.get(app)?.id !== asked.id) {
          waiting.set(app, asked);
          const reached = arrival;
          arrival = yield* Deferred.make<void>();
          yield* Deferred.succeed(reached, undefined);
        }
        return { refused: waitingText(windows > 0) };
      });

    const open = Effect.sync(() => [
      ...[...waiting.values()].map((asked) => {
        const known = records.get(asked.app);
        const same = known !== undefined && canonical(known.command) === canonical(asked.command);
        return {
          ...asked,
          refused: false,
          before: same ? undefined : known?.command,
          secretChanged: same,
        };
      }),
      ...[...records]
        .filter(([app, entry]) => entry.answer === "refused" && !waiting.has(app))
        .map(([app, entry]) => ({
          ...identify(app, entry.command, entry.secrets.at(-1) ?? null),
          refused: true,
          before: undefined,
          secretChanged: false,
        })),
    ]);

    const waitForWindow = Effect.acquireUseRelease(
      Effect.sync(() => {
        windows += 1;
      }),
      () =>
        waiting.size > 0
          ? Effect.void
          : Deferred.await(arrival).pipe(
              Effect.timeoutOption(commandQuestionWaitMillis),
              Effect.asVoid,
            ),
      () =>
        Effect.forkDetach(
          Effect.sleep("3 seconds").pipe(
            Effect.andThen(
              Effect.sync(() => {
                windows -= 1;
              }),
            ),
          ),
        ),
    );

    const answer = (id: string, allow: boolean) =>
      Effect.gen(function* () {
        const asked = (yield* open).find((question) => question.id === id);
        if (asked === undefined) return yield* new CommandQuestionGone();
        yield* save(
          asked.app,
          asked.command,
          asked.secrets,
          allow ? "allowed" : "refused",
          "person",
        );
        if (waiting.get(asked.app)?.id === id) waiting.delete(asked.app);
        return { app: asked.app, command: asked.command };
      });

    const forget = (app: string) =>
      Effect.suspend(() => {
        waiting.delete(app);
        return records.has(app) ? change(app, undefined) : Effect.void;
      });

    return { check, open, answer, forget, waitForWindow, save, fingerprint };
  });
export type CommandApprovals = Effect.Success<ReturnType<typeof commandApprovals>>;
