import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { Schema } from "effect";

export type StoredFiles = Array<{ path: string; data: Buffer }>;

const Size = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Index = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Size])));
const indexBytes = 4 * 1024 * 1024;

// external: Messages reach the log, so they carry no file names or site data.
export class SnapshotError extends Error {}

export const packFiles = (files: StoredFiles, limit: number) => {
  const size = files.reduce((sum, { data }) => sum + data.length, 0);
  if (size > limit) throw new SnapshotError("Browser profile exceeded its size limit");
  const index = Buffer.from(JSON.stringify(files.map(({ path, data }) => [path, data.length])));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(index.length);
  return promisify(gzip)(Buffer.concat([header, index, ...files.map(({ data }) => data)]), {
    level: 1,
  });
};

export const unpackFiles = async (bytes: Buffer, limit: number): Promise<StoredFiles> => {
  const raw: Buffer = await promisify(gunzip)(bytes, { maxOutputLength: limit + indexBytes });
  let offset = 4 + raw.readUInt32BE(0);
  const index = Schema.decodeUnknownSync(Index)(raw.toString("utf8", 4, offset));
  const files = index.map(([path, size]) => {
    const data = raw.subarray(offset, offset + size);
    offset += size;
    return { path, data };
  });
  if (offset !== raw.length) throw new Error("Invalid packed files");
  return files;
};
