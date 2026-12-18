import type { Journey } from "../contracts/journey.ts";

const local = {
  surface: "local-api",
  instance: "local",
} as const;

const cloud = {
  surface: "cloud-api",
  instance: "cloud",
  person: "signed-in",
} as const;

const selfHost = {
  surface: "self-host-api",
  instance: "self-host",
  person: "signed-in",
} as const;

export const transferLocal = {
  id: "fork-files.transfer-local",
  feature: "apps.fork-files",
  ...local,
  title:
    "Local's API stores uploaded bytes under a handle, gives identical bytes the same handle, and downloads them whole or by byte range with an ETag naming their SHA-256",
  proves: ["apps.fork-files/api-upload", "apps.fork-files/api-download"],
  checkpoints: [],
} as const satisfies Journey;

export const transferCloud = {
  id: "fork-files.transfer-cloud",
  feature: "apps.fork-files",
  ...cloud,
  title:
    "Cloud's API stores uploaded bytes under a handle, gives identical bytes the same handle, and downloads them whole or by byte range with an ETag naming their SHA-256",
  proves: ["apps.fork-files/api-upload", "apps.fork-files/api-download"],
  checkpoints: [],
} as const satisfies Journey;

export const transferSelfHost = {
  id: "fork-files.transfer-self-host",
  feature: "apps.fork-files",
  ...selfHost,
  title:
    "Self-host's API stores uploaded bytes under a handle, gives identical bytes the same handle, and downloads them whole or by byte range with an ETag naming their SHA-256",
  proves: ["apps.fork-files/api-upload", "apps.fork-files/api-download"],
  checkpoints: [],
} as const satisfies Journey;

export const linksLocal = {
  id: "fork-files.links-local",
  feature: "apps.fork-files",
  ...local,
  title:
    "Local's API mints a download link and an upload link that work with a plain GET and PUT and no credential",
  proves: ["apps.fork-files/api-links"],
  checkpoints: [],
} as const satisfies Journey;

export const linksCloud = {
  id: "fork-files.links-cloud",
  feature: "apps.fork-files",
  ...cloud,
  title:
    "Cloud's API mints a download link and an upload link that work with a plain GET and PUT and no credential",
  proves: ["apps.fork-files/api-links"],
  checkpoints: [],
} as const satisfies Journey;

export const linksSelfHost = {
  id: "fork-files.links-self-host",
  feature: "apps.fork-files",
  ...selfHost,
  title:
    "Self-host's API mints a download link and an upload link that work with a plain GET and PUT and no credential",
  proves: ["apps.fork-files/api-links"],
  checkpoints: [],
} as const satisfies Journey;

export const manageCloud = {
  id: "fork-files.manage-cloud",
  feature: "apps.fork-files",
  ...cloud,
  leavesOut: ["managed-app"],
  title:
    "Cloud's API lists, reads and deletes the organization's files, and reads and changes the file lifetime",
  proves: ["apps.fork-files/api-manage"],
  checkpoints: [],
} as const satisfies Journey;

export const manageSelfHost = {
  id: "fork-files.manage-self-host",
  feature: "apps.fork-files",
  ...selfHost,
  leavesOut: ["managed-app"],
  title:
    "Self-host's API lists, reads and deletes the organization's files, and reads and changes the file lifetime",
  proves: ["apps.fork-files/api-manage"],
  checkpoints: [],
} as const satisfies Journey;

export const lifetimeCloud = {
  id: "fork-files.lifetime-cloud",
  feature: "apps.fork-files",
  ...cloud,
  title: "Cloud's API refuses a file lifetime shorter than 1 hour or longer than 365 days",
  proves: ["apps.fork-files/lifetime-out-of-range"],
  checkpoints: [],
} as const satisfies Journey;

export const lifetimeSelfHost = {
  id: "fork-files.lifetime-self-host",
  feature: "apps.fork-files",
  ...selfHost,
  title: "Self-host's API refuses a file lifetime shorter than 1 hour or longer than 365 days",
  proves: ["apps.fork-files/lifetime-out-of-range"],
  checkpoints: [],
} as const satisfies Journey;

export const cliPut = {
  id: "fork-files.cli-put",
  feature: "apps.fork-files",
  surface: "cli",
  title: "executor files put uploads a file and prints its handle, and files get returns its bytes",
  instance: "local",
  proves: ["apps.fork-files/cli-put"],
  checkpoints: [],
} as const satisfies Journey;

export const cliPutSelfHost = {
  id: "fork-files.cli-put-self-host",
  feature: "apps.fork-files",
  surface: "cli",
  title:
    "executor files put against self-host uploads a file with an access token and prints its handle, and files get returns its bytes",
  instance: "self-host",
  person: "signed-in",
  proves: ["apps.fork-files/cli-put"],
  checkpoints: [],
} as const satisfies Journey;

export const cliPutType = {
  id: "fork-files.cli-put-type",
  feature: "apps.fork-files",
  surface: "cli",
  title: "executor files put names a file's content type from its extension",
  instance: "local",
  proves: ["apps.fork-files/cli-put-type"],
  checkpoints: [],
} as const satisfies Journey;

export const cliGet = {
  id: "fork-files.cli-get",
  feature: "apps.fork-files",
  surface: "cli",
  title:
    "executor files get saves a file checked against its SHA-256, and --resume finishes an interrupted download",
  instance: "local",
  proves: ["apps.fork-files/cli-get"],
  checkpoints: [],
} as const satisfies Journey;

export const mcpResource = {
  id: "fork-files.mcp-resource",
  feature: "apps.fork-files",
  surface: "mcp",
  title:
    "A file a tool returns arrives as a resource link the agent reads with resources/read, and a file too large to read inline is refused with a signed link",
  instance: "local",
  proves: ["apps.fork-files/mcp-resource"],
  checkpoints: [],
} as const satisfies Journey;

export const mcpResourceCloud = {
  id: "fork-files.mcp-cloud",
  feature: "apps.fork-files",
  surface: "mcp",
  title:
    "On Cloud, a file a tool returns arrives as a resource link the agent reads with resources/read, and a file too large to read inline is refused with a signed link",
  instance: "cloud",
  person: "signed-in",
  proves: ["apps.fork-files/mcp-resource"],
  checkpoints: [],
} as const satisfies Journey;
