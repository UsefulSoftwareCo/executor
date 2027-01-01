import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-memory-kills",
  kind: "invariant",
  tests: {
    "reads-the-runs-own-cgroup": {
      title:
        "memory kills are counted in the run's own cgroup subtree whatever the machine lost, and machine-wide, saying so, only where that cgroup has no count",
      invariant: "memory-kills-read-the-runs-own-cgroup",
    },
    "a-container-lost-to-memory": {
      title:
        "a container counts as lost to memory by Docker's flag, and as suspected by a SIGKILL Docker did not record",
      invariant: "memory-kills-of-a-container-outlive-its-flag",
    },
    "only-the-runs-own-stop-explains-a-sigkill": {
      title:
        "a SIGKILL Docker recorded is the run's own only when its stop reached the time limit, so one somebody else asked for meanwhile is still suspected",
      invariant: "memory-kills-only-the-runs-stop-explains-a-sigkill",
    },
  },
} as const satisfies TestFile;
