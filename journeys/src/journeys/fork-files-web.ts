import { onBoth } from "./hosted-pair.ts";

export const list = onBoth({
  prefix: "fork-files-web",
  name: "list",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) =>
    `On ${product}, the Files page lists the files apps stored with their app, newest first`,
  proves: ["apps.fork-files/list"],
  checkpoints: [
    {
      id: "listed",
      behavior: "apps.fork-files/list",
      caption:
        "The Files page lists each stored file with its type, size and app, and one uploaded over the API",
    },
  ],
});

export const filter = onBoth({
  prefix: "fork-files-web",
  name: "filter",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) => `On ${product}, Filter by app narrows the Files page to one app's files`,
  proves: ["apps.fork-files/filter-by-app"],
  checkpoints: [
    {
      id: "filtered",
      behavior: "apps.fork-files/filter-by-app",
      caption: "Choosing an app lists only the files that app stored",
    },
    {
      id: "restored",
      behavior: "apps.fork-files/filter-by-app",
      caption: "Choosing All apps lists every file again",
    },
  ],
});

export const preview = onBoth({
  prefix: "fork-files-web",
  name: "preview",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) => `On ${product}, choosing a file opens a preview of its contents`,
  proves: ["apps.fork-files/preview"],
  checkpoints: [
    {
      id: "previewed",
      behavior: "apps.fork-files/preview",
      caption: "The preview shows the stored file's contents, its Executor URI and Download",
    },
  ],
});

export const previewStructured = onBoth({
  prefix: "fork-files-web",
  name: "structured",
  feature: "apps.fork-files",
  title: (product) =>
    `On ${product}, JSON, YAML and TOML files preview as text, with JSON indented`,
  proves: ["apps.fork-files/preview-structured"],
  checkpoints: [
    {
      id: "json-formatted",
      behavior: "apps.fork-files/preview-structured",
      caption: "A JSON file stored on one line opens indented, one field to a line",
    },
    {
      id: "json-raw",
      behavior: "apps.fork-files/preview-structured",
      caption: "Raw shows the JSON on the one line it was stored on",
    },
    {
      id: "yaml",
      behavior: "apps.fork-files/preview-structured",
      caption: "A YAML file opens as text",
    },
    {
      id: "toml",
      behavior: "apps.fork-files/preview-structured",
      caption: "A TOML file opens as text",
    },
  ],
});

export const remove = onBoth({
  prefix: "fork-files-web",
  name: "delete",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) =>
    `On ${product}, Delete file removes a file from the list and stops its download links`,
  proves: ["apps.fork-files/delete"],
  checkpoints: [
    {
      id: "confirm",
      behavior: "apps.fork-files/delete",
      caption: "Delete asks to confirm before it removes the file",
    },
    {
      id: "deleted",
      behavior: "apps.fork-files/delete",
      caption: "After a reload the file is gone from the list",
    },
  ],
});

export const deleteNeedsManage = onBoth({
  prefix: "fork-files-web",
  name: "no-delete",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) => `On ${product}, a member who cannot manage files is offered no Delete`,
  proves: ["apps.fork-files/delete-needs-manage"],
  checkpoints: [
    {
      id: "no-delete",
      behavior: "apps.fork-files/delete-needs-manage",
      caption: "The member sees the file and Download, and no Delete",
    },
  ],
});

export const missingFile = onBoth({
  prefix: "fork-files-web",
  name: "missing",
  selfHostBuildsApps: true,
  feature: "apps.fork-files",
  title: (product) =>
    `On ${product}, previewing a file that was removed, or that a member cannot reach, says it is no longer available`,
  proves: ["apps.fork-files/missing-file"],
  checkpoints: [
    {
      id: "removed",
      behavior: "apps.fork-files/missing-file",
      caption: "A removed file's preview says the file is no longer available",
    },
    {
      id: "unreachable",
      behavior: "apps.fork-files/missing-file",
      caption: "A file of an app a member cannot use says the same, and shows nothing of it",
    },
  ],
});

export const lifetimeAdminsOnly = onBoth({
  prefix: "fork-files-web",
  name: "ttl-admins",
  feature: "apps.fork-files",
  title: (product) => `On ${product}, a member cannot change the file lifetime`,
  proves: ["apps.fork-files/lifetime-admins-only"],
  checkpoints: [
    {
      id: "disabled",
      behavior: "apps.fork-files/lifetime-admins-only",
      caption: "For a member the lifetime, its unit and Save are disabled",
    },
  ],
});

export const lifetimeOutOfRange = onBoth({
  prefix: "fork-files-web",
  name: "ttl-range",
  feature: "apps.fork-files",
  title: (product) =>
    `On ${product}, a file lifetime longer than 365 days or shorter than 1 hour cannot be saved`,
  proves: ["apps.fork-files/lifetime-out-of-range"],
  checkpoints: [
    {
      id: "too-long",
      behavior: "apps.fork-files/lifetime-out-of-range",
      caption: "366 days leaves Save disabled",
    },
    {
      id: "too-short",
      behavior: "apps.fork-files/lifetime-out-of-range",
      caption: "Half an hour leaves Save disabled",
    },
    {
      id: "unchanged",
      behavior: "apps.fork-files/lifetime-out-of-range",
      caption: "After a reload the Files tab still shows the lifetime that was saved",
    },
  ],
});

export const lifetimeSaved = onBoth({
  prefix: "fork-files-web",
  name: "ttl-saved",
  feature: "apps.fork-files",
  title: (product) => `On ${product}, an owner saves a file lifetime of 36 hours and it stays`,
  proves: ["apps.fork-files/lifetime"],
  checkpoints: [
    {
      id: "saved",
      behavior: "apps.fork-files/lifetime",
      caption: "Save shows Saved",
    },
    {
      id: "reloaded",
      behavior: "apps.fork-files/lifetime",
      caption: "After a reload the Files tab shows 36 hours",
    },
  ],
});
