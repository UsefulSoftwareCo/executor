import type { Feature } from "../../contracts/feature.ts";
import {
  cli,
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
} from "../../implementation/build.ts";

const hostedFileTransfer = [
  orgApi("PUT", "/files"),
  orgApi("GET", "/files/:handle"),
  orgApi("POST", "/files/upload-url"),
  orgApi("POST", "/files/:handle/download-url"),
] as const;

const hostedFileList = [
  orgApi("GET", "/files"),
  orgApi("GET", "/files/:handle/details"),
  orgApi("DELETE", "/files/:handle"),
] as const;

const lifetime = [orgApi("GET", "/blob-settings"), orgApi("PUT", "/blob-settings")] as const;

export const feature: Feature = {
  id: "apps.fork-files",
  title: "Files",
  summary:
    "Keep the files apps store and agents upload by handle: upload and download them, look through and preview them on the Files page, and set how long they are kept.",
  reaches: [
    ...hosted(
      ["Sidebar", "Files", "A file", "Preview, Download, Delete"],
      [
        orgRoute("/files"),
        orgApi("GET", "/files"),
        orgApi("GET", "/files/:handle/details"),
        orgApi("POST", "/files/:handle/download-url"),
        orgApi("DELETE", "/files/:handle"),
      ],
    ),
    ...hosted(["Sidebar", "Settings", "Files", "Blob"], [orgRoute("/settings"), ...lifetime]),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [...hostedFileTransfer, ...hostedFileList, ...lifetime],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("PUT", "/api/files"),
        http("GET", "/api/files/:handle"),
        http("POST", "/api/files/upload-url"),
        http("POST", "/api/files/:handle/download-url"),
      ],
    ),
    reach("cli", ["Run executor files put with a path"], [cli("executor files put")]),
    reach("cli", ["Run executor files get with a handle"], [cli("executor files get")]),
    reach("mcp", ["Read a file a tool returned with resources/read"]),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "The Files page lists the organization's files with their type, size, app, when each was created and when it expires.",
      proof: "A file an app stored appears in the list until it expires.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "filter-by-app",
      outcome: "works",
      observed: "Filter by app narrows the list to the files one app stored; All apps restores it.",
      proof: "Every listed file names the chosen app.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "preview",
      outcome: "works",
      observed:
        "Choosing a file opens a preview of it, such as a PDF, Markdown, an image, a table, HTML or a media player, with its Executor URI and Download.",
      proof: "The preview shows the contents of the stored file.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "preview-structured",
      outcome: "works",
      observed:
        "A JSON, YAML or TOML file previews as highlighted text. JSON is indented, and Raw shows it as it was stored.",
      proof:
        "Formatted puts each JSON field on its own line and Raw shows the stored line; the YAML and TOML files show their lines.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "download",
      outcome: "works",
      observed: "Download on a file downloads its bytes through a short-lived link.",
      proof: "The downloaded bytes match the stored file's SHA-256.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "delete",
      outcome: "works",
      observed:
        "Delete file, after confirming, removes the file so apps can no longer read it and its links stop working.",
      proof:
        "The file is gone from the list after a reload, and a download link minted earlier fails.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "delete-needs-manage",
      outcome: "refuses",
      observed: "A person who cannot manage the organization's files is offered no Delete.",
      proof: "The file stays listed.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "missing-file",
      outcome: "refuses",
      observed:
        "Opening the preview of a file that was removed, or that you cannot reach, says the file is no longer available.",
      proof: "No file contents are shown.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "lifetime",
      outcome: "works",
      observed:
        "In organization settings, the Files tab sets how long stored files are kept, between 1 hour and 365 days, and Save shows Saved.",
      proof: "After a reload the tab shows the saved lifetime.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "lifetime-admins-only",
      outcome: "refuses",
      observed:
        "Only organization owners and admins can change the file lifetime; for anyone else it is disabled.",
      proof: "The saved lifetime does not change.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "lifetime-out-of-range",
      outcome: "refuses",
      observed: "A file lifetime shorter than 1 hour or longer than 365 days is refused.",
      proof: "The saved lifetime does not change.",
      surfaces: ["cloud-web", "self-host-web", "cloud-api", "self-host-api"],
    },
    {
      id: "api-upload",
      outcome: "works",
      observed:
        "Uploading bytes with their type returns the file's handle, and uploading identical bytes again returns the same handle.",
      proof: "Downloading that handle returns the uploaded bytes.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-download",
      outcome: "works",
      observed:
        "Downloading a file by handle returns its bytes with an ETag naming their SHA-256, and a byte range returns only that part.",
      proof: "The bytes hash to the SHA-256 the ETag names.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-links",
      outcome: "works",
      observed:
        "A download link or an upload link is minted for a short time and works with a plain GET or PUT and no other credential.",
      proof:
        "The download link returns the file's bytes, and a file put through the upload link can be downloaded by its handle.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-unknown-file",
      outcome: "refuses",
      observed:
        "A handle that names no file is refused as not found, and an expired one as expired.",
      proof: "No bytes are returned.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-manage",
      outcome: "works",
      observed:
        "With a token, the organization's files are listed, read and deleted the way the Files page does, and the file lifetime is read and changed.",
      proof: "A deleted file no longer appears in the list.",
      surfaces: ["cloud-api", "self-host-api"],
    },
    {
      id: "cli-put",
      outcome: "works",
      observed:
        "executor files put uploads a file and prints its handle, SHA-256, size, type and expiry as JSON.",
      proof: "executor files get with that handle returns the same bytes.",
      surfaces: ["cli"],
    },
    {
      id: "cli-put-type",
      outcome: "works",
      observed:
        "executor files put without --content-type stores the type the file's extension names, such as application/yaml for config.yml.",
      proof: "The printed handle names that content type.",
      surfaces: ["cli"],
    },
    {
      id: "cli-get",
      outcome: "works",
      observed:
        "executor files get saves a file and checks it against its SHA-256, and --resume finishes an interrupted download.",
      proof: "The saved file's SHA-256 matches the one printed.",
      surfaces: ["cli"],
    },
    {
      id: "cli-get-terminal",
      outcome: "refuses",
      observed:
        "executor files get without --output refuses to write a file's bytes to a terminal.",
      proof: "Nothing is written and the command exits 1.",
      surfaces: ["cli"],
    },
    {
      id: "mcp-resource",
      outcome: "works",
      observed:
        "A file a tool returns arrives as a resource link the agent reads with resources/read, or through a signed link when it is too large to read inline.",
      proof: "The read returns the stored file's bytes.",
      surfaces: ["mcp"],
    },
  ],
};
