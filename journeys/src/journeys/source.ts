import type { Journey } from "../contracts/journey.ts";

export const cliFiles = {
  id: "source.cli-files",
  feature: "apps.source",
  surface: "cli",
  title: "executor apps source prints the working source files",
  instance: "local",
  proves: ["apps.source/browse-files"],
  checkpoints: [],
} as const satisfies Journey;

export const cliHistory = {
  id: "source.cli-history",
  feature: "apps.source",
  surface: "cli",
  title: "executor apps history lists commits with the newest first",
  instance: "local",
  proves: ["apps.source/history"],
  checkpoints: [],
} as const satisfies Journey;

export const commit = {
  id: "source.commit",
  feature: "apps.source",
  surface: "cli",
  title: "executor apps commit saves a full snapshot, deletes missing files, and does not deploy",
  instance: "local",
  proves: ["apps.source/commit-without-deploy"],
  checkpoints: [],
} as const satisfies Journey;

export const staleCommit = {
  id: "source.stale-commit",
  feature: "apps.source",
  surface: "cli",
  title: "A commit based on an older commit is rejected and not saved",
  instance: "local",
  proves: ["apps.source/stale-commit-refused"],
  checkpoints: [],
} as const satisfies Journey;

export const out = {
  id: "source.out",
  feature: "apps.source",
  surface: "cli",
  title: "executor apps source --out writes every file, binary ones included",
  instance: "local",
  proves: ["apps.source/write-source-to-directory"],
  checkpoints: [],
} as const satisfies Journey;

export const largeBinary = {
  id: "source.large-binary",
  feature: "apps.large-files",
  surface: "cli",
  title: "A folder or JSON file with a binary file of several megabytes keeps its exact bytes",
  instance: "local",
  proves: ["apps.large-files/large-binary-files"],
  checkpoints: [],
} as const satisfies Journey;

export const webFiles = {
  id: "source.web-files",
  feature: "apps.source",
  surface: "local-web",
  title: "Source lists the working files and shows the one you choose",
  instance: "local",
  proves: ["apps.source/browse-files"],
  checkpoints: [
    { id: "files", behavior: "apps.source/browse-files", caption: "Source lists the files" },
    {
      id: "file",
      behavior: "apps.source/browse-files",
      caption: "Choosing a file shows its contents",
    },
  ],
} as const satisfies Journey;

export const webHistory = {
  id: "source.web-history",
  feature: "apps.source",
  surface: "local-web",
  title: "History lists commits, with one saved from the CLI at the top",
  instance: "local",
  proves: ["apps.source/history"],
  checkpoints: [
    {
      id: "history",
      behavior: "apps.source/history",
      caption: "History shows the CLI commit first",
    },
  ],
} as const satisfies Journey;
