import { ByteSize } from "effect";

export const requestBodyLimits = {
  default: ByteSize.mebibytes(1),
  auth: ByteSize.mebibytes(1),
  appInput: ByteSize.mebibytes(8),
  source: ByteSize.mebibytes(24),
  toolInput: ByteSize.mebibytes(64),
} as const;
