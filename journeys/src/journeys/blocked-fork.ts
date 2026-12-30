import type { Surface } from "../contracts/feature.ts";
import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const notYetProven =
  "not yet proven: a fork-only feature whose e2e/ scenario was retired on 2026-12-09 when the fork adopted upstream's journeys; no journey or surface test covers it yet, and porting one is pending (see notes/fork-delta.md, Coverage to port)";

const on = (
  surfaces: ReadonlyArray<Surface>,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> =>
  surfaces.flatMap((surface) =>
    behaviors.map((behavior) => ({ behavior, surface, seam: notYetProven })),
  );

const taskFilesNotJourneyed =
  "not yet proven: a call that names a file shows it in the task's detail with a link to its preview on the Files page, and the link is marked expired or deleted after. fork-files.mcp-cloud proves a tool returns such a file, and fork-insights-web.tasks-cloud and fork-insights-web.tasks-self-host prove a task's detail; no journey yet follows a file link from a task, or deletes the file and opens the task again";

const recordingOffNotJourneyed =
  "not yet proven: turning off recording of arguments or responses also deletes the ones already stored. fork-insights-web.settings-cloud and fork-insights-web.settings-self-host prove the switch saves; no journey yet opens an earlier task after the switch to see its arguments gone";

const downloadNeverSettles =
  "product defect: after Download is chosen the Files page never settles again. The page runs the download through leaveDocument (packages/ui/src/implementation/hooks/settle.ts), which marks the document as settling until it unloads, while a download link answers an attachment and the document stays, so html[data-settling] stays above 0 and no later step or checkpoint can run. Unblock by not marking the document as leaving when the link only downloads";

const noUpstreamRegistry =
  "harness cannot reach it: the proof is a listing that exists only in the upstream registry and is not in the self-host server's own public registry, so a journey must make the upstream serve one. Self-host reads its upstream from EXECUTOR_REGISTRY_URL (apps/hosted/self-host/src/implementation/executor-services.ts), by default the public Executor registry, and journeys have no network beyond loopback: the container's lookup fails with a name-resolution error (logged as The upstream app catalog could not be checked for this name), so no upstream listing can exist. The lab has no stand-in for an upstream registry (lab/README.md lists the catalog feed for Local, an npm registry and OAuth providers), and the harness hands a self-host instance no EXECUTOR_REGISTRY_URL. Unblock with a registry stand-in the harness points a self-host instance at; the registry's own answers are already recorded in fork-catalog-skills.public-registry and fork-catalog-skills.unknown-listing";

const filesNeverExpired =
  "harness cannot reach it: the behavior has two halves, a handle that names no file (404 BlobNotFound on the download, 404 FileNotFound on a link; fork-files.transfer-local, fork-files.transfer-cloud and fork-files.transfer-self-host assert it) and a file whose lifetime has ended (410 BlobExpired, 410 FileExpired). The second cannot be set up through a public surface: a handle lives a week by default and an organization may shorten that to one hour at the least, no journey may wait or poll, and the clock control (lab/src/implementation/controlled-clock.ts) exists only for in-process tests. Moving a stored expiry into the past with the server stopped was tried on Local: after the restart the same request answered 404 instead of 410, so the server had already dropped the file, which is not the expired answer either. Unblock with a way to age a file that leaves it expired and unremoved (a clock the journey controls, or a host setting that stretches the removal delay)";

const cliHasNoTerminal =
  "harness cannot reach it: executor files get refuses to write bytes to stdout only when process.stdout.isTTY, and the CLI driver (lab/src/implementation/cli.ts) runs every command with piped stdout and stdin ignored, so a command never sees a terminal and fork-files.cli-put prints the bytes instead (the refusal's exit 1 cannot happen). Unblock with a CLI driver option that runs a command on a pseudo-terminal";

const archiveSettingsNotSettled =
  "product defect: an owner's Settings page on Cloud, where Archive organization and Unarchive organization are, reads as settled while the organisation's default app and account are still being provisioned: its Delete organization card says how many apps and accounts are deleted with it, first 0 apps and 0 accounts, then 1 app and 0 accounts, then 1 app and 1 account, and nothing on the page reads provisioning state. The same seam blocks organization-settings/rename on Cloud. The behavior is proven on self-host by fork-organization-archive.archive-self-host and fork-organization-archive.unarchive-self-host, and the list, the All organizations menu item and the archived banner on Cloud by fork-organization-archive.list-cloud";

const insightsBlocked = (
  surfaces: ReadonlyArray<Surface>,
  behaviors: ReadonlyArray<BehaviorId>,
  seam: string,
): ReadonlyArray<Blocked> =>
  surfaces.flatMap((surface) => behaviors.map((behavior) => ({ behavior, surface, seam })));

const hostedWeb = ["cloud-web", "self-host-web"] as const;

export const forkBlocked: ReadonlyArray<Blocked> = [
  {
    behavior: "apps.source/move-provider",
    surface: "self-host-api",
    seam: "harness cannot reach it: the self-host fixture cannot restart a preserved volume with a GitHub App installation and an Artifacts namespace. The offline provider test exercises the routing journal and real Git transfers with simulated provider APIs.",
  },
  ...insightsBlocked(hostedWeb, ["apps.fork-files/download"], downloadNeverSettles),
  ...insightsBlocked(
    ["local-api", "cloud-api", "self-host-api"],
    ["apps.fork-files/api-unknown-file"],
    filesNeverExpired,
  ),
  ...insightsBlocked(["cli"], ["apps.fork-files/cli-get-terminal"], cliHasNoTerminal),
  ...insightsBlocked(
    hostedWeb,
    ["activity.fork-task-insights/linked-files"],
    taskFilesNotJourneyed,
  ),
  ...insightsBlocked(
    hostedWeb,
    ["activity.fork-task-insights/recording-off-deletes"],
    recordingOffNotJourneyed,
  ),
  ...insightsBlocked(
    ["self-host-api"],
    ["publishing.fork-own-catalog/own-listings-only"],
    noUpstreamRegistry,
  ),
  ...on(["local-api"], ["publishing.fork-own-catalog/layered-catalog"]),
  ...insightsBlocked(
    ["cloud-web"],
    [
      "organizations.organization-settings/archive",
      "organizations.organization-settings/unarchive",
    ],
    archiveSettingsNotSettled,
  ),
];
