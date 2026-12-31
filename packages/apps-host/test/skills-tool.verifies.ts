import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-skills-tool",
  kind: "invariant",
  tests: {
    "a-page-given-as-the-name-opens": {
      title:
        "the skills tool opens a page given as the name when one skill of that app lists it, a skill's own name wins, and otherwise the refusal names the call for each candidate",
      invariant: "skills-tool-opens-a-page-given-as-the-name",
    },
    "a-page-given-as-name-and-file-opens": {
      title:
        "the skills tool opens a page given both as the name and as the file, and refuses when several skills list it, when the two are different pages or when the name is a skill without that file",
      invariant: "skills-tool-opens-a-page-given-twice",
    },
    "a-short-revision-is-the-whole-one": {
      title:
        "the skills tool prints 12 characters of a revision and checks the short and the whole one alike, for lists, skills and pages of either app format",
      invariant: "skills-tool-revision-is-short",
    },
    "an-invalid-revision-opens-the-page-and-says-so": {
      title:
        "a revision with digits missing or none at all opens the current page, and the first line of the answer says that it was not checked",
      invariant: "skills-tool-invalid-revision-opens-with-a-notice",
    },
    "a-revision-nobody-can-check-is-not-called-changed": {
      title:
        "while an app's own server does not list its skills, a revision is refused as impossible to check and not as changed, and the call without it reads",
      invariant: "skills-tool-claims-no-change-it-cannot-see",
    },
    "a-page-costs-one-list-and-one-file": {
      title:
        "opening a page of a skill an app serves itself asks that app for one skill list and that one file, whichever way the page is named",
      invariant: "skills-tool-page-costs-two-requests",
    },
    "a-listed-page-that-cannot-be-read-is-not-missing": {
      title:
        "a page the app lists but does not hand over is refused as unreadable with the call to repeat, and one unreadable copy does not make another skill's page the only one",
      invariant: "skills-tool-unreadable-page-is-not-missing",
    },
    "a-miss-in-an-incomplete-list-says-so": {
      title:
        "while an app's own server does not list its skills, a page found among the others opens, and a miss says that the list is incomplete",
      invariant: "skills-tool-miss-names-an-incomplete-list",
    },
    "a-revision-holds-for-the-list-and-its-page": {
      title:
        "with a revision given, another list is refused before any file is read, and a page that differs from the list is never handed over",
      invariant: "skills-tool-list-and-page-are-one-copy",
    },
    "a-skill-left-out-hides-no-change": {
      title:
        "an app with a skill that is left out for a fault in its header still reports that its skills changed since a revision",
      invariant: "skills-tool-left-out-skill-hides-no-change",
    },
    "every-refusal-names-the-next-call": {
      title:
        "each refusal of the skills tool says what was wrong and names a call that then succeeds, with no schema error in it",
      invariant: "skills-tool-refusals-name-the-next-call",
    },
  },
} as const satisfies TestFile;
