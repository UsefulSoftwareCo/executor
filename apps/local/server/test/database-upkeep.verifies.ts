import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-database-upkeep",
  kind: "invariant",
  tests: {
    "deleted-space-is-reused": {
      title: "a table whose rows are replaced every day stops growing",
      invariant: "local-database-reuses-deleted-space",
    },
    "tables-are-not-rewritten": {
      title: "the daily vacuum leaves every table and index in its file",
      invariant: "local-database-vacuum-rewrites-nothing",
    },
    "a-start-comes-first": {
      title: "nothing is vacuumed in the first five minutes after a start",
      invariant: "local-database-vacuum-waits-after-a-start",
    },
    "requests-run-between-tables": {
      title: "a request can run after each vacuumed table",
      invariant: "local-database-vacuum-pauses-after-each-table",
    },
    "a-damaged-table-stops-no-other": {
      title: "a table that cannot be vacuumed is named in a warning and the others are vacuumed",
      invariant: "local-database-vacuum-passes-a-damaged-table",
    },
    "a-backlog-is-cleared-in-steps": {
      title:
        "a table of mostly deleted rows is read a few megabytes at a time and its indexes built anew one by one before its vacuum",
      invariant: "local-database-clears-a-backlog-in-steps",
    },
    "the-log-is-bounded": {
      title: "the database's write-ahead log stops growing while the server runs",
      invariant: "local-database-bounds-its-write-ahead-log",
    },
    "a-cut-off-table-waits-a-day": {
      title:
        "a table whose vacuum was cut off by the server's end is left out after the next start and tried again a day later",
      invariant: "local-database-vacuum-puts-off-cut-off-tables",
    },
    "a-table-cut-off-twice-is-left": {
      title:
        "after two interrupted vacuums a table is left alone, with one warning that says what to do, until the next version",
      invariant: "local-database-vacuum-gives-up-after-two",
    },
  },
} as const satisfies TestFile;
