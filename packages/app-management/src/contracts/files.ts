import { Context, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  OpenApi,
  type HttpApiMiddleware,
} from "effect/http-api";
import { ApiError } from "@executor-js/utils/api-error";

export const FileNotFound = ApiError.define({
  tag: "FileNotFound",
  status: 404,
  message: "This file does not exist, or it has been removed.",
});

export const FileExpired = ApiError.define({
  tag: "FileExpired",
  status: 410,
  message: "This file has expired.",
});

export const FilesUnavailable = ApiError.define({
  tag: "FilesUnavailable",
  status: 503,
  message: "This host cannot store or link files right now.",
});

const TransferNotFound = ApiError.define({
  tag: "BlobNotFound",
  status: 404,
  message: "This file does not exist, or it has been removed.",
});
const TransferExpired = ApiError.define({
  tag: "BlobExpired",
  status: 410,
  message: "This file has expired.",
});
const TransferTooLarge = ApiError.define({
  tag: "BlobTooLarge",
  status: 413,
  fields: { maximum: Schema.Number, requested: Schema.optional(Schema.Number) },
  message: "This file is larger than this host stores.",
});
const TransferLengthRequired = ApiError.define({
  tag: "FileLengthRequired",
  status: 411,
  message: "This host needs the size of an upload before it starts: send a Content-Length header.",
});
const TransferIntegrity = ApiError.define({
  tag: "BlobIntegrityError",
  status: 400,
  fields: { reason: Schema.String },
  message: "The uploaded bytes do not match what the request declared.",
});
const TransferRangeInvalid = ApiError.define({
  tag: "BlobRangeInvalid",
  status: 416,
  message: "That range cannot be read.",
});
const TransferUnreadable = ApiError.define({
  tag: "BlobUpstreamFailed",
  status: 400,
  message: "The upload could not be read.",
});
const TransferUnavailable = ApiError.define({
  tag: "BlobUnavailable",
  status: 503,
  message: "This host cannot store files right now.",
});

export const FileUploaded = Schema.Struct({
  id: Schema.String,
  sha256: Schema.String,
  size: Schema.Number,
  contentType: Schema.String,
  expiresAt: Schema.String,
}).annotate({ httpApiStatus: 201 });

export const FileDownloadLinkRequest = Schema.Struct({
  expiresInSeconds: Schema.optional(Schema.Int),
  filename: Schema.optional(Schema.String),
});

export const FileUploadLinkRequest = Schema.Struct({
  expiresInSeconds: Schema.optional(Schema.Int),
  contentType: Schema.optional(Schema.String),
  maxBytes: Schema.optional(Schema.Int),
});

export const FileLink = Schema.Struct({
  url: Schema.String,

  expiresAt: Schema.String,
});
export type FileLink = typeof FileLink.Type;

export const fileContentTypeHeader = "x-executor-content-type";

const downloadErrors = [
  TransferNotFound,
  TransferExpired,
  TransferRangeInvalid,
  TransferUnavailable,
];
const uploadErrors = [
  TransferTooLarge,
  TransferLengthRequired,
  TransferIntegrity,
  TransferUnreadable,
  TransferUnavailable,
];
const linkErrors = [FileNotFound, FileExpired, FilesUnavailable];
const describe = {
  download:
    "Download a file's bytes. Supports single byte ranges, so an interrupted download resumes. The answer's ETag is quoted sha256-<hex>, naming the exact bytes.",
  upload: `Store the request body as a new file. Name its type in ${fileContentTypeHeader} or Content-Type. Answers 201 with the file's handle; identical bytes already stored answer with that file's handle. Answers 413 above the host's limit and 411 when this host needs a Content-Length.`,
  downloadUrl:
    "Mint a short-lived URL that downloads this file with an ordinary GET and no other credential. The URL is a bearer secret.",
  uploadUrl:
    "Mint a short-lived URL that accepts one or more uploads with an ordinary PUT and no other credential. The URL is a bearer secret.",
};

const rootFileTransfer = <I extends HttpApiMiddleware.AnyId, S>(access: Context.Key<I, S>) => {
  const tenant = Schema.Struct({});
  const file = Schema.Struct({ handle: Schema.NonEmptyString });
  return HttpApi.make("file-transfer").add(
    HttpApiGroup.make("files")
      .add(
        HttpApiEndpoint.get("download", "/files/:handle", {
          params: file,
          error: downloadErrors,
        }).annotate(OpenApi.Description, describe.download),
        HttpApiEndpoint.put("upload", "/files", {
          params: tenant,
          success: FileUploaded,
          error: uploadErrors,
        }).annotate(OpenApi.Description, describe.upload),
        HttpApiEndpoint.post("downloadUrl", "/files/:handle/download-url", {
          params: file,
          payload: FileDownloadLinkRequest,
          success: FileLink,
          error: linkErrors,
        }).annotate(OpenApi.Description, describe.downloadUrl),
        HttpApiEndpoint.post("uploadUrl", "/files/upload-url", {
          params: tenant,
          payload: FileUploadLinkRequest,
          success: FileLink,
          error: linkErrors,
        }).annotate(OpenApi.Description, describe.uploadUrl),
      )
      .prefix("/api")
      .middleware(access),
  );
};

const organizationFields = { organization: Schema.NonEmptyString };

const organizationFileTransfer = <I extends HttpApiMiddleware.AnyId, S>(
  access: Context.Key<I, S>,
) => {
  const tenant = Schema.Struct(organizationFields);
  const file = Schema.Struct({ ...organizationFields, handle: Schema.NonEmptyString });
  return HttpApi.make("file-transfer").add(
    HttpApiGroup.make("files")
      .add(
        HttpApiEndpoint.get("download", "/files/:handle", {
          params: file,
          error: downloadErrors,
        }).annotate(OpenApi.Description, describe.download),
        HttpApiEndpoint.put("upload", "/files", {
          params: tenant,
          success: FileUploaded,
          error: uploadErrors,
        }).annotate(OpenApi.Description, describe.upload),
        HttpApiEndpoint.post("downloadUrl", "/files/:handle/download-url", {
          params: file,
          payload: FileDownloadLinkRequest,
          success: FileLink,
          error: linkErrors,
        }).annotate(OpenApi.Description, describe.downloadUrl),
        HttpApiEndpoint.post("uploadUrl", "/files/upload-url", {
          params: tenant,
          payload: FileUploadLinkRequest,
          success: FileLink,
          error: linkErrors,
        }).annotate(OpenApi.Description, describe.uploadUrl),
      )
      .prefix("/api/organizations/:organization")
      .middleware(access),
  );
};

export type FileTransferApi<
  I extends HttpApiMiddleware.AnyId,
  S,
  T extends Schema.Struct.Fields,
> = T extends typeof organizationFields
  ? ReturnType<typeof organizationFileTransfer<I, S>>
  : ReturnType<typeof rootFileTransfer<I, S>>;

export type AnyFileTransferApi<I extends HttpApiMiddleware.AnyId, S> =
  | FileTransferApi<I, S, {}>
  | FileTransferApi<I, S, typeof organizationFields>;

export function fileTransferApi<I extends HttpApiMiddleware.AnyId, S>(
  prefix: "/api",
  access: Context.Key<I, S>,
): FileTransferApi<I, S, {}>;
export function fileTransferApi<I extends HttpApiMiddleware.AnyId, S>(
  prefix: "/api/organizations/:organization",
  access: Context.Key<I, S>,
): FileTransferApi<I, S, typeof organizationFields>;
export function fileTransferApi<I extends HttpApiMiddleware.AnyId, S>(
  prefix: "/api" | "/api/organizations/:organization",
  access: Context.Key<I, S>,
) {
  return prefix === "/api" ? rootFileTransfer(access) : organizationFileTransfer(access);
}
