import {
  aesGcmCredentials,
  CredentialsError,
  StorageError,
  type AccountId,
  type CredentialReference,
  type CredentialSource,
} from "@executor-js/sdk/core";
import { randomUuid } from "@executor-js/utils/random-uuid";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Path,
  Queue,
  Redacted,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { Base64 } from "effect/encoding";
import {
  OnlyKeptValues,
  onePasswordLimits,
  OnePasswordConnection,
  OnePasswordReference,
  onePasswordSource,
  type NewServiceAccount,
  type OnePasswordField,
  type OnePasswordItem,
  type OnePasswordLogin,
} from "../contracts/one-password.ts";
import { writeAtomically } from "./atomic-file.ts";
import {
  concernsSignIn,
  onePasswordCommand,
  unavailable,
  type OnePasswordAuth,
} from "./one-password-command.ts";

const fileName = "one-password.json";
const fileIdentity = "local:one-password" as AccountId;
const Saved = Schema.Struct({
  services: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, token: Schema.String }),
  ),
});
const SavedFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), encrypted: Schema.String }),
);

const Accounts = Schema.Array(
  Schema.Struct({
    url: Schema.String,
    email: Schema.optional(Schema.String),
    user_uuid: Schema.NonEmptyString,
  }),
);
const Vaults = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));
const Items = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    vault: Schema.Struct({ id: Schema.String, name: Schema.optional(Schema.String) }),
  }),
);
const readableTypes = new Set(["STRING", "CONCEALED", "EMAIL", "URL"]);
const Fields = Schema.Struct({
  fields: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.String,
        label: Schema.optional(Schema.String),
        section: Schema.optional(
          Schema.Struct({ id: Schema.String, label: Schema.optional(Schema.String) }),
        ),
        value: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
});

interface Kept {
  readonly value: Redacted.Redacted<string>;
  readonly confirmedAt: number | undefined;
  readonly asked: boolean;
  used: boolean;
}
interface Life {
  readonly asked: boolean;
  readonly time: Duration.Duration;
}
interface Wanted {
  readonly answer: Deferred.Deferred<Redacted.Redacted<string>, CredentialsError>;
  readonly refused: string | undefined;
}
interface Line {
  readonly waiting: Map<string, Wanted>;
  readonly reading: Map<string, Wanted>;
  readonly kept: Map<string, Kept>;
  working: boolean;
  quiet: { readonly until: number; readonly error: CredentialsError } | undefined;
  readonly problems: Map<string, CredentialsError>;
}

export const openOnePassword = (
  directory: string,
  encryptionKey: Redacted.Redacted<string>,
  problemsChanged: Effect.Effect<void> = Effect.void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scope = yield* Scope.Scope;
    const command = yield* onePasswordCommand;
    const cipher = yield* aesGcmCredentials(encryptionKey, globalThis.crypto);
    const location = path.join(directory, fileName);
    const oneQuestion = yield* Semaphore.make(1);
    const oneChange = yield* Semaphore.make(1);
    const lines = new Map<string, Line>();
    const jobs = yield* Queue.unbounded<Effect.Effect<void>>();
    yield* Queue.take(jobs).pipe(
      Effect.flatMap((job) => Effect.forkIn(job, scope)),
      Effect.forever,
      Effect.forkIn(scope),
    );

    const saved = Effect.gen(function* () {
      if (!(yield* fs.exists(location))) return [];
      const file = yield* Schema.decodeUnknownEffect(SavedFile)(yield* fs.readFileString(location));
      const bytes = yield* Effect.fromResult(Base64.decode(file.encrypted));
      const opened = yield* cipher.decrypt(fileIdentity, Redacted.make(bytes));
      return (yield* Schema.decodeUnknownEffect(Saved)(Redacted.value(opened))).services;
    }).pipe(Effect.mapError(() => unavailable("unreadable")));
    const save = (services: (typeof Saved.Type)["services"]) =>
      Effect.gen(function* () {
        const encrypted = yield* cipher.encrypt(fileIdentity, Redacted.make({ services }));
        yield* writeAtomically(
          process.platform,
          directory,
          location,
          JSON.stringify({ version: 1, encrypted: Base64.encode(encrypted) }),
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );
      }).pipe(Effect.mapError(() => new StorageError()));

    const authOf = (connection: string): Effect.Effect<OnePasswordAuth, CredentialsError> => {
      const at = connection.indexOf(":");
      const id = connection.slice(at + 1);
      return connection.slice(0, at) === "account"
        ? Effect.succeed({ kind: "account", account: id })
        : Effect.flatMap(saved, (services) => {
            const service = services.find((each) => each.id === id);
            return service === undefined
              ? Effect.fail(unavailable("removed"))
              : Effect.succeed({ kind: "service", token: Redacted.make(service.token) });
          });
    };
    const asking = <A>(auth: OnePasswordAuth, work: Effect.Effect<A, CredentialsError>) =>
      auth.kind === "account" ? oneQuestion.withPermit(work) : work;

    const readOne = (auth: OnePasswordAuth, reference: string, again: boolean) =>
      command
        .run("read", ["read", "--no-newline", ...(again ? ["--cache=false"] : []), reference], auth)
        .pipe(
          Effect.filterOrFail(
            (value) => Redacted.value(value) !== "",
            () => unavailable("not_found"),
          ),
        );
    const readTogether = (
      auth: OnePasswordAuth,
      references: ReadonlyArray<string>,
      again: boolean,
    ) =>
      Effect.gen(function* () {
        const mark = `<${yield* Effect.sync(() => randomUuid())}>`;
        const template = `${references.map((each) => `${mark}{{ ${each} }}`).join("")}${mark}`;
        const output = yield* command.run(
          "inject",
          ["inject", ...(again ? ["--cache=false"] : [])],
          auth,
          template,
        );
        const values = Redacted.value(output).split(mark).slice(1, -1);
        if (values.length !== references.length || values.includes(""))
          return yield* unavailable("failed");
        return new Map(references.map((each, index) => [each, Redacted.make(values[index] ?? "")]));
      });

    const lineOf = (connection: string) => {
      const existing = lines.get(connection);
      if (existing !== undefined) return existing;
      const line: Line = {
        waiting: new Map(),
        reading: new Map(),
        kept: new Map(),
        working: false,
        quiet: undefined,
        problems: new Map(),
      };
      lines.set(connection, line);
      return line;
    };
    const wasRead = (line: Line, reference: string) =>
      Effect.suspend(() => {
        return line.problems.delete(reference) ? problemsChanged : Effect.void;
      });
    const notRead = (line: Line, reference: string, error: CredentialsError) =>
      Effect.suspend(() => {
        const known = line.problems.get(reference)?.unavailable?.reason;
        line.problems.set(reference, error);
        return known === error.unavailable?.reason ? Effect.void : problemsChanged;
      });
    const keep = (
      line: Line,
      reference: string,
      value: Redacted.Redacted<string>,
      life: Life,
      refused?: string,
    ) =>
      Effect.gen(function* () {
        yield* wasRead(line, reference);
        if (line.waiting.get(reference)?.refused === Redacted.value(value)) return;
        const now = yield* Clock.currentTimeMillis;
        const entry: Kept = {
          value,
          confirmedAt: refused === Redacted.value(value) ? now : undefined,
          asked: life.asked,
          used: refused !== undefined,
        };
        line.kept.set(reference, entry);
        yield* Queue.offer(
          jobs,
          Effect.sleep(life.time).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (line.kept.get(reference) === entry) line.kept.delete(reference);
              }),
            ),
          ),
        );
      });
    const answer = (
      line: Line,
      reference: string,
      wanted: Wanted,
      life: Life,
      result: Effect.Effect<Redacted.Redacted<string>, CredentialsError>,
    ) =>
      result.pipe(
        Effect.tap((value) => keep(line, reference, value, life, wanted.refused)),
        Effect.tapError((error) => notRead(line, reference, error)),
        Effect.exit,
        Effect.flatMap((exit) =>
          Effect.suspend(() => {
            line.reading.delete(reference);
            return Deferred.done(wanted.answer, exit);
          }),
        ),
      );
    const giveUp = (line: Line, error: CredentialsError) =>
      Effect.gen(function* () {
        const wanted = [...line.reading, ...line.waiting];
        line.reading.clear();
        line.waiting.clear();
        line.quiet = {
          until: (yield* Clock.currentTimeMillis) + Duration.toMillis(onePasswordLimits.quietTime),
          error,
        };
        yield* Effect.forEach(
          wanted,
          ([reference, { answer }]) =>
            Effect.andThen(notRead(line, reference, error), Deferred.fail(answer, error)),
          { discard: true },
        );
      });

    const timed = <A>(auth: OnePasswordAuth, read: Effect.Effect<A, CredentialsError>) =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const result = yield* Effect.result(read);
        const took = (yield* Clock.currentTimeMillis) - started;
        const { askedAfter, valueLife } = onePasswordLimits;
        const asked = auth.kind === "account" && took >= Duration.toMillis(askedAfter);
        const life: Life = {
          asked,
          time:
            auth.kind === "service" ? valueLife.service : asked ? valueLife.asked : valueLife.usual,
        };
        return { result, life };
      });
    const readNext = (connection: string, line: Line) =>
      Effect.gen(function* () {
        const auth = yield* authOf(connection);
        return yield* asking(
          auth,
          Effect.gen(function* () {
            const asked = [...line.waiting].slice(0, onePasswordLimits.readTogether);
            for (const [reference, wanted] of asked) {
              line.waiting.delete(reference);
              line.reading.set(reference, wanted);
            }
            const again = asked.some(([, { refused }]) => refused !== undefined);
            const others = [...line.kept].flatMap(([each, { asked, used }]) =>
              asked && used && !line.reading.has(each) ? [each] : [],
            );
            const together = [...asked.map(([reference]) => reference), ...others].slice(
              0,
              onePasswordLimits.readTogether,
            );
            if (together.length > 1) {
              const { result: read, life } = yield* timed(
                auth,
                readTogether(auth, together, again),
              );
              if (read._tag === "Success") {
                for (const [reference, value] of read.success) {
                  const wanted = line.reading.get(reference);
                  yield* wanted === undefined
                    ? keep(line, reference, value, life)
                    : answer(line, reference, wanted, life, Effect.succeed(value));
                }
                return;
              }
              if (concernsSignIn(read.failure)) return yield* read.failure;
            }
            for (const [reference, wanted] of asked) {
              const { result: read, life } = yield* timed(auth, readOne(auth, reference, again));
              if (read._tag === "Failure" && concernsSignIn(read.failure))
                return yield* read.failure;
              yield* answer(line, reference, wanted, life, Effect.fromResult(read));
            }
          }),
        );
      }).pipe(
        Effect.catch((error) => giveUp(line, error)),
        Effect.catchDefect(() => giveUp(line, unavailable("failed"))),
      );

    const work = (connection: string, line: Line): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (line.waiting.size === 0) {
          line.working = false;
          return Effect.void;
        }
        return Effect.andThen(readNext(connection, line), work(connection, line));
      });

    const answered = ({ answer }: Wanted) =>
      Deferred.await(answer).pipe(
        Effect.timeoutOrElse({
          duration: onePasswordLimits.answerTime,
          orElse: () => Effect.fail(unavailable("timed_out")),
        }),
      );
    const valueOf = (connection: string, reference: string, refused: string | undefined) =>
      Effect.gen(function* () {
        const line = lineOf(connection);
        const now = yield* Clock.currentTimeMillis;
        const kept = line.kept.get(reference);
        const queued = line.waiting.get(reference);
        const reading = line.reading.get(reference);
        if (kept !== undefined) {
          const outdated = refused ?? queued?.refused ?? reading?.refused;
          const usable =
            outdated === undefined ||
            Redacted.value(kept.value) !== outdated ||
            (kept.confirmedAt !== undefined &&
              now - kept.confirmedAt < Duration.toMillis(onePasswordLimits.refusedTime));
          if (usable) {
            kept.used = true;
            return kept.value;
          }
          line.kept.delete(reference);
        }
        if (yield* OnlyKeptValues) return yield* unavailable("unasked");
        if (line.quiet !== undefined && now < line.quiet.until) return yield* line.quiet.error;
        if (
          queued === undefined &&
          reading !== undefined &&
          (refused === undefined || reading.refused !== undefined)
        )
          return yield* answered(reading);
        const wanted: Wanted = {
          answer: queued?.answer ?? Deferred.makeUnsafe(),
          refused: refused ?? queued?.refused,
        };
        line.waiting.set(reference, wanted);
        if (!line.working) {
          line.working = true;
          yield* Queue.offer(jobs, work(connection, line));
        }
        return yield* answered(wanted);
      });

    const accepts = (pointer: CredentialReference) =>
      pointer.source === onePasswordSource &&
      Schema.is(OnePasswordConnection)(pointer.connection) &&
      Schema.is(OnePasswordReference)(pointer.reference);
    const source: CredentialSource = {
      accepts,
      read: ({ references, rejected }) =>
        Effect.forEach(
          Object.entries(references),
          ([field, pointer]) =>
            Effect.gen(function* () {
              if (!accepts(pointer)) return yield* unavailable("failed");
              const refused = rejected?.[field];
              const value = yield* valueOf(
                pointer.connection,
                pointer.reference,
                refused === undefined ? undefined : Redacted.value(refused),
              ).pipe(
                Effect.tapError((error) =>
                  Effect.flatMap(OnlyKeptValues, (showing) =>
                    showing
                      ? Effect.void
                      : notRead(lineOf(pointer.connection), pointer.reference, error),
                  ),
                ),
              );
              return [field, value] as const;
            }),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((entries) => Object.fromEntries(entries))),
    };

    const serviceLogin = ({ id, name }: { readonly id: string; readonly name: string }) =>
      ({ connection: `service:${id}`, kind: "service", label: name }) satisfies OnePasswordLogin;
    const listItems = (auth: OnePasswordAuth, vault?: string) =>
      command.json(Items)(
        "item list",
        ["item", "list", ...(vault === undefined ? [] : [`--vault=${vault}`])],
        auth,
      );
    return {
      source,
      problemOf: ({ connection, reference }: CredentialReference) =>
        Effect.gen(function* () {
          if (connection.startsWith("service:")) {
            const signIn = yield* Effect.result(authOf(connection));
            if (signIn._tag === "Failure") return signIn.failure.unavailable;
          }
          return lines.get(connection)?.problems.get(reference)?.unavailable;
        }),
      holds: ({ connection, reference }: CredentialReference) =>
        Effect.sync(() => lines.get(connection)?.kept.has(reference) === true),
      personIsHere: (connection: string) =>
        Effect.sync(() => {
          const line = lines.get(connection);
          if (line !== undefined) line.quiet = undefined;
        }),
      available: command.installed,
      logins: Effect.gen(function* () {
        const services = yield* saved;
        const accounts = yield* command.json(Accounts)("account list", ["account", "list"]);
        return [
          ...accounts.map(({ url, email, user_uuid }) => ({
            connection: `account:${user_uuid}`,
            kind: "account" as const,
            label: email === undefined ? url : `${email} (${url})`,
          })),
          ...services.map(serviceLogin),
        ];
      }),
      items: (
        connection: string,
      ): Effect.Effect<ReadonlyArray<OnePasswordItem>, CredentialsError> =>
        Effect.gen(function* () {
          const auth = yield* authOf(connection);
          const items =
            auth.kind === "account"
              ? yield* asking(auth, listItems(auth))
              : (yield* Effect.forEach(
                  yield* command.json(Vaults)("vault list", ["vault", "list"], auth),
                  ({ id, name }) =>
                    Effect.map(listItems(auth, id), (found) =>
                      found.map((item) => ({ ...item, vault: { id, name } })),
                    ),
                  { concurrency: 3 },
                )).flat();
          return items
            .map(({ id, title, vault }) => ({
              id,
              title,
              vault: { id: vault.id, name: vault.name ?? vault.id },
            }))
            .toSorted((a, b) => a.title.localeCompare(b.title));
        }),
      fields: (input: {
        readonly connection: string;
        readonly vault: string;
        readonly item: string;
      }): Effect.Effect<ReadonlyArray<OnePasswordField>, CredentialsError> =>
        Effect.gen(function* () {
          const auth = yield* authOf(input.connection);
          const { fields = [] } = yield* asking(
            auth,
            command.json(Fields)(
              "item get",
              ["item", "get", input.item, `--vault=${input.vault}`],
              auth,
            ),
          );
          return fields.flatMap(({ id, type, label, section, value }) => {
            const pointer = {
              source: onePasswordSource,
              connection: input.connection,
              reference: `op://${[input.vault, input.item, ...(section === undefined ? [] : [section.id]), id].join("/")}`,
            };
            return readableTypes.has(type) &&
              value !== undefined &&
              value !== "" &&
              accepts(pointer)
              ? [
                  {
                    label: label ?? id,
                    section: section?.label ?? null,
                    concealed: type === "CONCEALED",
                    pointer,
                  },
                ]
              : [];
          });
        }),
      addService: ({ name, token }: NewServiceAccount) =>
        Effect.gen(function* () {
          yield* command.json(Vaults)("vault list", ["vault", "list"], { kind: "service", token });
          const id = yield* Effect.sync(() => randomUuid());
          yield* oneChange.withPermit(
            Effect.flatMap(saved, (services) =>
              save([...services, { id, name, token: Redacted.value(token) }]),
            ),
          );
          return serviceLogin({ id, name });
        }),
      removeService: (connection: string) =>
        oneChange
          .withPermit(
            Effect.flatMap(saved, (services) =>
              save(services.filter(({ id }) => `service:${id}` !== connection)),
            ),
          )
          .pipe(
            Effect.andThen(Effect.sync(() => void lines.delete(connection))),
            Effect.andThen(problemsChanged),
          ),
    };
  });
export type OnePassword = Effect.Success<ReturnType<typeof openOnePassword>>;
