import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-deploy-guard",
  kind: "invariant",
  tests: {
    "full-history-answers": {
      title:
        "in a full checkout, with or without file contents, Git alone answers whether one commit contains another: forward, backward and diverged",
      invariant: "deploy-ancestry-from-full-history",
    },
    "unsure-asks-github": {
      title:
        "when a commit is unknown, history is missing, or Git is missing or fails, GitHub's comparison answers, and Git's own no is not believed",
      invariant: "deploy-ancestry-asks-github-when-git-cannot-tell",
    },
    "refuses-when-nobody-can-tell": {
      title:
        "when Git cannot tell and GitHub refuses, is out of requests or never answers, the deploy asks three times, or once when GitHub wants no more questions for now, then changes nothing, names the reason and says to run it again, and the next run goes on",
      invariant: "deploy-refuses-when-nobody-can-tell",
    },
    "never-backwards": {
      title:
        "whatever is live and wherever the branch is, a deploy only ever goes forward: an old job run again goes on with the newest commit, and without one it is refused",
      invariant: "deploy-never-moves-a-stage-backwards",
    },
    "gives-way-to-its-branch": {
      title:
        "a deploy whose branch moved on goes on with the new tip in the workflow without asking GitHub's API to compare, or fails when it cannot fetch it, and by hand leaves it to the tip's own deploy",
      invariant: "deploy-gives-way-to-its-branch",
    },
    "goes-on-as-the-tips-own-program": {
      title:
        "a deploy that goes on with the new tip installs that commit's packages and starts its deploy command as a new process, with the same options, and ends as that one does",
      invariant: "deploy-runs-the-code-it-deploys",
    },
    "only-from-its-branch": {
      title:
        "a deploy of a commit the branch does not hold is refused, says how to go on and changes nothing; one pushed only just now is waited for",
      invariant: "deploy-only-a-commit-of-its-branch",
    },
    "rollback-still-works": {
      title:
        "a rollback to the previous or a named commit, and the automatic one after a failed deploy, reach the older version, and the next deploy goes on from there, whether of the same commit, of a revert or of the bad commit's old job",
      invariant: "rollback-is-not-held-by-the-deploy-guard",
    },
  },
} as const satisfies TestFile;
