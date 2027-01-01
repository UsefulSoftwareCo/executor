import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-format-mismatch",
  kind: "invariant",
  tests: {
    "reads-long-sources": {
      title:
        "the format of an app's code is found after hundreds of thousands of characters of blank or unfinished lines or export names, and a source over the limit or one that can't be read keeps the build's own error",
      invariant: "format-mismatch-reads-long-sources",
    },
    "reads-ordinary-imports": {
      title:
        "the format of an app's code is found however its imports and exports are written, and text that only quotes them says nothing",
      invariant: "format-mismatch-reads-ordinary-imports",
    },
    "keeps-an-uncertain-answer": {
      title:
        "a failed deploy whose app code or migrations may have run keeps its own message, without the version its code needs or advice to deploy again",
      invariant: "format-mismatch-keeps-uncertain-answers",
    },
    "keeps-an-uncertain-reason-in-json": {
      title:
        "when a failed deploy may have run the app's code or migrations, the JSON that executor apps deploy prints keeps its reason",
      invariant: "format-mismatch-keeps-uncertain-reasons",
    },
    "hints-beside-a-quoted-check-first": {
      title:
        "a compiler error that quotes Executor's advice to check a deploy first still names the version the code needs",
      invariant: "format-mismatch-hints-beside-quoted-advice",
    },
    "hints-beside-a-quoted-time-limit": {
      title:
        "a compiler error that quotes Executor's message about its time limit still names the version the code needs",
      invariant: "format-mismatch-hints-beside-quoted-limits",
    },
    "keeps-the-answer-of-an-app-being-deleted": {
      title:
        "a deploy refused because the app is being deleted keeps its own message, without advice to deploy again",
      invariant: "format-mismatch-keeps-deletion-answers",
    },
    "keeps-the-reason-of-an-app-being-deleted-in-json": {
      title:
        "when a deploy is refused because the app is being deleted, the JSON that executor apps deploy prints keeps that reason",
      invariant: "format-mismatch-keeps-deletion-reasons",
    },
  },
} as const satisfies TestFile;
