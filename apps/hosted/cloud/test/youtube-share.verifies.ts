import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-youtube-share",
  kind: "invariant",
  tests: {
    "exact-at-once": {
      title:
        "however many calls an organization makes at once, exactly as many go to YouTube as fit into its daily share, every other one gets the used-up text with that moment's numbers, and another organization keeps its whole share",
      invariant: "cloud-youtube-share-counts-exactly",
    },
    "starts-again-at-midnight-pacific": {
      title:
        "a used-up share starts again at midnight Pacific time, in winter, in summer and on the days the clocks change",
      invariant: "cloud-youtube-share-follows-the-pacific-day",
    },
    "a-fault-stops-nobody": {
      title:
        "when the counter is missing, fails, cannot save or stays silent, or the organization is not known, the call goes to YouTube within a second and is recorded as uncounted, and calls to other Google services never wait for it",
      invariant: "cloud-youtube-share-fails-open",
    },
    "counted-once-before-it-is-sent": {
      title:
        "a call cancelled while it waits for its turn uses nothing, one cancelled while it is counted stays counted once, and neither goes to YouTube",
      invariant: "cloud-youtube-share-counts-once-before-sending",
    },
    "each-organization-has-its-own": {
      title:
        "when several organizations call at once, each uses only its own share, and none is stopped because another one's is used up",
      invariant: "cloud-youtube-share-is-per-organization",
    },
    "faults-are-reported-once-a-minute": {
      title:
        "however often the counter fails, one running copy of Cloud reports it at most once a minute, also when the report itself fails",
      invariant: "cloud-youtube-share-reports-faults-rarely",
    },
    "only-youtube-units": {
      title:
        "each YouTube call costs what Google's table says, searches and uploads use up no units and are never stopped, and other Google services are not counted",
      invariant: "cloud-youtube-share-counts-only-youtube",
    },
    "the-setting-is-exact": {
      title:
        "without the setting the share is on, count stops nobody, off counts nothing, and another text stops the deploy",
      invariant: "cloud-youtube-share-setting-is-exact",
    },
  },
} as const satisfies TestFile;
