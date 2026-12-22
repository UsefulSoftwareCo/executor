import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { Schema } from "effect";

export type CacheFiles = Array<{ path: string; data: Buffer }>;

const Size = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Index = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Size])));
const indexBytes = 4 * 1024 * 1024;

export const packCache = (files: CacheFiles) => {
  const index = Buffer.from(JSON.stringify(files.map(({ path, data }) => [path, data.length])));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(index.length);
  return promisify(gzip)(Buffer.concat([header, index, ...files.map(({ data }) => data)]), {
    level: 1,
  });
};

export const unpackCache = async (bytes: Buffer, limit: number): Promise<CacheFiles> => {
  const raw: Buffer = await promisify(gunzip)(bytes, { maxOutputLength: limit + indexBytes });
  let offset = 4 + raw.readUInt32BE(0);
  const index = Schema.decodeUnknownSync(Index)(raw.toString("utf8", 4, offset));
  const files = index.map(([path, size]) => {
    const data = raw.subarray(offset, offset + size);
    offset += size;
    return { path, data };
  });
  if (offset !== raw.length) throw new Error("Invalid cache size");
  return files;
};
