import { Effect, Option, Schema } from "effect";
import { deployRecordsBucket } from "@executor-js/hosted-cloud/deploy-bundles";
import { DeployRecord } from "../contracts/deploy.ts";
import { getObject, putObject } from "./cloudflare.ts";

const RecordIndex = Schema.Array(
  Schema.Struct({
    key: Schema.String,
    commit: Schema.String,
    outcome: Schema.String,
    startedAt: Schema.String,
  }),
);
type RecordIndex = typeof RecordIndex.Type;

const indexKey = "records/index.json";

const readIndex = (stage: string) =>
  getObject(deployRecordsBucket(stage), indexKey).pipe(
    Effect.flatMap((text) =>
      text === undefined
        ? Effect.succeed<RecordIndex>([])
        : Schema.decodeUnknownEffect(Schema.fromJsonString(RecordIndex))(text).pipe(Effect.orDie),
    ),
  );

const readRecord = (stage: string, key: string) =>
  getObject(deployRecordsBucket(stage), key).pipe(
    Effect.flatMap((text) =>
      text === undefined
        ? Effect.die(new Error(`Deploy record ${key} is listed but missing`))
        : Schema.decodeUnknownEffect(Schema.fromJsonString(DeployRecord))(text).pipe(Effect.orDie),
    ),
  );

export const servingRecords = (stage: string) =>
  readIndex(stage).pipe(
    Effect.map((index) =>
      index.filter((entry) => entry.outcome === "serving" || entry.outcome === "rolled-back"),
    ),
  );

export const latestServing = (stage: string) =>
  Effect.gen(function* () {
    const last = (yield* servingRecords(stage)).at(-1);
    return last === undefined ? Option.none() : Option.some(yield* readRecord(stage, last.key));
  });

export const servingRecordFor = (stage: string, commit: string) =>
  Effect.gen(function* () {
    const entry = (yield* servingRecords(stage)).findLast((item) => item.commit === commit);
    return entry === undefined ? Option.none() : Option.some(yield* readRecord(stage, entry.key));
  });

export const previousServing = (stage: string) =>
  Effect.gen(function* () {
    const serving = yield* servingRecords(stage);
    const current = serving.at(-1);
    const before = serving.findLast((entry) => entry.commit !== current?.commit);
    return before === undefined ? Option.none() : Option.some(yield* readRecord(stage, before.key));
  });

const recordKey = (record: DeployRecord) =>
  `records/${record.startedAt.replaceAll(":", "-")}-${record.commit}-${record.outcome}.json`;

const putRecord = (record: DeployRecord) =>
  Effect.gen(function* () {
    const key = recordKey(record);
    yield* putObject(
      deployRecordsBucket(record.stage),
      key,
      yield* Schema.encodeEffect(Schema.fromJsonString(DeployRecord))(record).pipe(Effect.orDie),
    );
    return key;
  });

export const completeRecord = (record: DeployRecord) => Effect.asVoid(putRecord(record));

export const writeRecord = (record: DeployRecord) =>
  Effect.gen(function* () {
    const bucket = deployRecordsBucket(record.stage);
    const key = yield* putRecord(record);
    const index = yield* readIndex(record.stage);
    yield* putObject(
      bucket,
      indexKey,
      JSON.stringify([
        ...index,
        { key, commit: record.commit, outcome: record.outcome, startedAt: record.startedAt },
      ]),
    );
    return key;
  });
