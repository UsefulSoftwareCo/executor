import { notRunNext, notRunSummaryOf } from "../contracts/verdict.ts";
import { Schema } from "effect";
import type {
  EvidenceItem,
  EvidenceStatus,
  ProofManifest,
  ProofSubject,
  Verdict,
} from "../contracts/proof-manifest.ts";
import {
  addedCountOf,
  needsOwnerReview,
  ownerReviewReasons,
  ownerReviewTopics,
  removedCountOf,
  verdictReason,
  type ManifestGate,
} from "../contracts/proof-manifest.ts";
import { listPaths } from "./gate/report.ts";
import {
  bundleFileUrl,
  bundleUrl,
  traceViewerUrl,
  type BundleToken,
} from "../contracts/proof-store.ts";

export const proofCommentMarker = "<!-- executor-proof:v1 -->";

export const commentMarkerFor = (subject: ProofSubject) =>
  subject._tag === "PullRequest"
    ? proofCommentMarker
    : `<!-- executor-proof:v1 ${subject._tag === "Rehearsal" ? "rehearsal" : "mainline"}:${subject.branch} -->`;

export type BundleLocation = {
  readonly viewer: string;
  readonly file: (path: string) => string;
  readonly trace: (path: string) => string;
  readonly notStored: string | undefined;
};

export const storedLocation = (token: BundleToken): BundleLocation => ({
  viewer: bundleUrl(token),
  file: (path) => bundleFileUrl(token, path),
  trace: (path) => traceViewerUrl(token, path),
  notStored: undefined,
});

export const notStoredLocation = (runUrl: string, reason: string): BundleLocation => ({
  viewer: runUrl,
  file: () => runUrl,
  trace: () => runUrl,
  notStored: reason,
});

export const ProofCommentState = Schema.Struct({
  head: Schema.String,
  verdict: Schema.String,
  url: Schema.String,
});
export type ProofCommentState = typeof ProofCommentState.Type;
const ProofCommentStateJson = Schema.fromJsonString(ProofCommentState);

const stateLine = (state: ProofCommentState) =>
  `<!-- executor-proof-state ${Schema.encodeSync(ProofCommentStateJson)(state)} -->`;

export const readCommentState = (body: string) => {
  const match = /<!-- executor-proof-state (\{.*?\}) -->/u.exec(body);
  if (match === null) return undefined;
  const decoded = Schema.decodeUnknownResult(ProofCommentStateJson)(match[1]);
  return decoded._tag === "Success" ? decoded.success : undefined;
};

const short = (sha: string) => sha.slice(0, 7);

const verdictIcon: { readonly [V in Verdict]: string } = {
  pass: "✅",
  fail: "❌",
  inconclusive: "⚠️",
};
const verdictWord: { readonly [V in Verdict]: string } = {
  pass: "Proof passed",
  fail: "Proof failed",
  inconclusive: "Proof inconclusive",
};
const statusIcon: { readonly [S in EvidenceStatus]: string } = {
  passed: "✅",
  failed: "❌",
  skipped: "⚠️",
  "not-run": "⚠️",
  "evidence-missing": "⚠️",
};
const statusWord: { readonly [S in EvidenceStatus]: string } = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  "not-run": "not run",
  "evidence-missing": "evidence missing",
};

const escapeCell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", " ");
const escapeFact = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_[\]|~]/gu, (character) => `&#${character.charCodeAt(0)};`);
const escapeAttribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const formatBytes = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const formatMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
const change = (base: number, head: number) => {
  const percent = ((head - base) / base) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
};

const fileOf = (item: EvidenceItem, role: string) => item.files.find((file) => file.role === role);

const maxDiffLines = 40;
const maxPairs = 3;

export const proofCommentBounds = { listed: 8, lineCharacters: 400, characters: 32_000 } as const;

const clip = (text: string, characters: number = proofCommentBounds.lineCharacters) =>
  text.length <= characters ? text : `${text.slice(0, characters - 1)}…`;

const bounded = <A>(
  items: ReadonlyArray<A>,
  render: (item: A) => string,
  more: (hidden: number) => string,
  listed: number = proofCommentBounds.listed,
) => [
  ...items.slice(0, listed).map((item) => clip(render(item))),
  ...(items.length > listed ? [clip(more(items.length - listed))] : []),
];

export type CommentContext = {
  readonly manifest: ProofManifest;
  readonly location: BundleLocation;
  readonly pullRequestHead: string;
};

export const renderProofComment = ({ manifest, location, pullRequestHead }: CommentContext) => {
  const viewer = location.viewer;
  const { counts, commits, verdict } = manifest;
  const lines: Array<string> = [
    commentMarkerFor(manifest.subject),
    stateLine({ head: commits.head, verdict, url: viewer }),
  ];
  const outdated = manifest.subject._tag === "PullRequest" && pullRequestHead !== commits.head;
  lines.push(
    outdated
      ? `### ⏳ Outdated proof for \`${short(commits.head)}\``
      : `### ${verdictIcon[verdict]} ${verdictWord[verdict]}${needsOwnerReview(manifest) ? " · needs its owner's review" : ""} · ${counts.passed}/${counts.planned} passed`,
  );
  lines.push(
    "",
    `Head \`${short(commits.head)}\` vs base \`${short(commits.base)}\` · failed ${counts.failed} · skipped ${counts.skipped} · not run ${counts.notRun} · missing evidence ${counts.evidenceMissing}`,
  );
  if (manifest.subject._tag === "Rehearsal")
    lines.push(
      "",
      "> [!NOTE]",
      `> Rehearsal of the proof pipeline from branch \`${manifest.subject.branch}\` at \`${short(commits.head)}\`, posted here to check the format. It is about that branch's commit and says nothing about this pull request's commits.`,
    );
  if (location.notStored !== undefined)
    lines.push(
      "",
      "> [!WARNING]",
      clip(
        `> The proof store did not take this bundle: ${escapeCell(location.notStored)}. Links below lead to the workflow run, which keeps the bundle as an artifact.`,
      ),
    );
  if (manifest.gate?.proofCode.touched === true)
    lines.push(
      "",
      "> [!CAUTION]",
      clip(
        `> **This change touches the code that produces proof** (${escapeCell(listPaths(manifest.gate.proofCode.paths))}${manifest.gate.proofCode.pathCount > manifest.gate.proofCode.paths.length ? `, ${manifest.gate.proofCode.pathCount} files in all` : ""}). Everything in this comment was produced by the changed code. Review that code before trusting it.`,
      ),
    );
  if (outdated)
    lines.push(
      "",
      "> [!WARNING]",
      `> The pull request is now at \`${short(pullRequestHead)}\`. This proof (${verdict}) is for \`${short(commits.head)}\` and is not the current result; new proof has not arrived.`,
    );
  const reason = manifest.verdictFrom === "gate" ? undefined : verdictReason(manifest);
  if (manifest.verdictFrom === "gate" && needsOwnerReview(manifest) && !outdated)
    lines.push(
      "",
      `This is the gate's verdict. It also needs its owner's review before it is merged, because ${ownerReviewReasons(manifest).join("; and ")}; the verdict alone does not stand for it.`,
    );
  if (verdict === "inconclusive" && !outdated)
    lines.push(
      "",
      "> [!WARNING]",
      reason === undefined
        ? "> Inconclusive is not a pass: at least one planned item was skipped, did not run, or is missing evidence."
        : clip(`> Inconclusive is not a pass: ${reason}.`),
    );
  if (verdict === "pass" && reason !== undefined && !outdated)
    lines.push("", clip(`Pass: ${reason}.`));
  if (manifest.plan !== undefined) {
    const expected = manifest.plan.planned.flatMap((journey) =>
      journey.expectedChanged.map((checkpoint) => `${journey.journey}.${checkpoint}`),
    );
    lines.push(
      "",
      manifest.plan.planned.length === 0
        ? `Journeys: none of the ${manifest.plan.considered} journeys is affected by this change.`
        : `Journeys: ${manifest.plan.planned.length} of ${manifest.plan.considered} planned${manifest.plan.notAffected === 0 ? "" : ` · not affected: ${manifest.plan.notAffected}`}${expected.length === 0 ? "" : ` · ${expected.length} checkpoint${expected.length === 1 ? "" : "s"} expected to change:`}`,
      ...bounded(
        expected,
        (checkpoint) => `- \`${escapeCell(checkpoint)}\``,
        (hidden) => `- and ${hidden} more in the [viewer](${viewer})`,
      ),
    );
  }
  const failing = manifest.evidence.filter((item) => item.status !== "passed");
  if (failing.length > 0)
    lines.push(
      "",
      "> [!CAUTION]",
      ...bounded(
        failing,
        (item) =>
          `> ${statusIcon[item.status]} **${escapeCell(clip(item.caption, 120))}** (${item.surface}) ${statusWord[item.status]}${item.detail === undefined ? "" : `: ${escapeCell(clip(item.detail, 160))}`} · [view](${viewer}#item-${item.id})`,
        (hidden) => `> and ${hidden} more that did not pass, in the [viewer](${viewer})`,
      ),
    );
  const failedChecks = manifest.checks.filter((check) => check.status !== "passed");
  if (manifest.checks.length > 0)
    lines.push(
      "",
      `Checks: ${manifest.checks.length - failedChecks.length} of ${manifest.checks.length} passed`,
      ...bounded(
        failedChecks,
        (check) => `- ${escapeCell(clip(check.name, 160))} ${check.status}`,
        (hidden) => `- and ${hidden} more`,
      ),
    );
  lines.push(
    "",
    location.notStored === undefined
      ? `**[Open the proof viewer](${viewer})** · [workflow run](${manifest.run.url})`
      : `**[Workflow run with the bundle](${manifest.run.url})**`,
  );
  if (manifest.gate !== undefined) lines.push(...renderGateSection(manifest.gate));

  const diff = manifest.contractDiff;
  const fixture = diff.base !== commits.base || diff.head !== commits.head;
  lines.push("", `#### Contract diff${fixture ? " (fixture repository)" : ""}`, "");
  if (diff.surfaces.length === 0) lines.push(`No change under \`${diff.root}/\`.`);
  else {
    let budget = maxDiffLines;
    let hidden = 0;
    for (const surface of diff.surfaces.slice(proofCommentBounds.listed))
      hidden += addedCountOf(surface) + removedCountOf(surface);
    for (const surface of diff.surfaces.slice(0, proofCommentBounds.listed)) {
      const changed = [
        ...surface.removed.map((line) => `➖ <code>${escapeFact(clip(line, 200))}</code>`),
        ...surface.added.map((line) => `➕ <code>${escapeFact(clip(line, 200))}</code>`),
      ];
      const shown = changed.slice(0, Math.max(budget, 0));
      hidden += addedCountOf(surface) + removedCountOf(surface) - shown.length;
      budget -= shown.length;
      lines.push(
        "",
        clip(`**${surface.surface}** (+${addedCountOf(surface)} −${removedCountOf(surface)})`),
        ...shown.map((line) => `${line}<br>`),
      );
    }
    if (hidden > 0)
      lines.push(
        `${hidden} more lines${diff.surfaces.length > proofCommentBounds.listed ? ` across ${diff.surfaces.length} surfaces` : ""} in the [viewer](${viewer}).`,
      );
  }

  const pairs = manifest.evidence
    .filter(
      (item) => item.type === "screenshot-pair" && fileOf(item, "before") && fileOf(item, "after"),
    )
    .sort((left, right) => Number(left.status === "passed") - Number(right.status === "passed"))
    .slice(0, maxPairs);
  if (pairs.length > 0) {
    lines.push("", "#### Before → after");
    for (const item of pairs) {
      const before = location.file(fileOf(item, "before")!.path);
      const after = location.file(fileOf(item, "after")!.path);
      const alt = escapeAttribute(clip(item.caption, 120));
      lines.push(
        "",
        clip(
          `${statusIcon[item.status]} **${escapeCell(clip(item.caption, 120))}** · ${item.surface}${item.viewport === undefined ? "" : ` ${item.viewport}`}`,
        ),
        "",
        `| Before \`${short(commits.base)}\` | After \`${short(commits.head)}\` |`,
        "|---|---|",
        `| <a href="${before}"><img src="${before}" width="180" alt="${alt}, before"></a> | <a href="${after}"><img src="${after}" width="180" alt="${alt}, after"></a> |`,
      );
    }
  }

  const videos = manifest.evidence.filter(
    (item) => fileOf(item, "video") && fileOf(item, "poster"),
  );
  for (const item of videos.slice(0, 2)) {
    const video = fileOf(item, "video")!;
    const poster = location.file(fileOf(item, "poster")!.path);
    lines.push(
      "",
      `<a href="${location.file(video.path)}"><img src="${poster}" width="360" alt="Play: ${escapeAttribute(clip(item.caption, 120))}"></a>`,
      "",
      `▶ ${statusIcon[item.status]} [${escapeCell(clip(item.caption, 120))}](${location.file(video.path)}) · ${formatBytes(video.bytes)}`,
    );
  }

  lines.push(
    "",
    `All ${manifest.evidence.length} evidence items, with their traces, videos and transcripts, are in the [viewer](${viewer}).`,
  );

  const timingChanges = manifest.timings.filter(
    (timing) => timing.baseMs === undefined || timing.baseMs !== timing.headMs,
  );
  const sizeChanges = manifest.sizes.filter(
    (size) => size.baseBytes === undefined || size.baseBytes !== size.headBytes,
  );
  if (timingChanges.length + sizeChanges.length > 0) {
    lines.push(
      "",
      "#### Timings and sizes that changed",
      "",
      "| Measure | Base | Head | Change |",
      "|---|---|---|---|",
    );
    lines.push(
      ...bounded(
        [
          ...timingChanges.map(
            (timing) =>
              `| ${escapeCell(clip(timing.name, 120))} | ${timing.baseMs === undefined ? "–" : formatMs(timing.baseMs)} | ${formatMs(timing.headMs)} | ${timing.baseMs === undefined || timing.baseMs === 0 ? "new" : change(timing.baseMs, timing.headMs)} |`,
          ),
          ...sizeChanges.map(
            (size) =>
              `| ${escapeCell(clip(size.name, 120))} | ${size.baseBytes === undefined ? "–" : formatBytes(size.baseBytes)} | ${formatBytes(size.headBytes)} | ${size.baseBytes === undefined || size.baseBytes === 0 ? "new" : change(size.baseBytes, size.headBytes)} |`,
          ),
        ],
        (row) => row,
        (hidden) => `| and ${hidden} more in the viewer | | | |`,
      ),
    );
  } else lines.push("", "No timing or size changed.");

  return fitComment(
    lines,
    [
      "",
      `<sub>${location.notStored === undefined ? `[Viewer](${viewer}) · [manifest.json](${viewer}manifest.json)` : "Bundle not stored"} · run ${manifest.run.id} attempt ${manifest.run.attempt} tested \`${short(commits.tested)}\` · built by the pipeline, not by the pull request author</sub>`,
    ],
    viewer,
  );
};

const fitComment = (
  lines: ReadonlyArray<string>,
  footer: ReadonlyArray<string>,
  viewer: string,
) => {
  const cut = ["```", "", `The rest of this proof is in the [viewer](${clip(viewer)}).`];
  const room =
    proofCommentBounds.characters -
    [...footer, ...cut].reduce((sum, line) => sum + clip(line).length + 1, 0);
  const kept: Array<string> = [];
  let used = 0;
  let fenced = false;
  for (const line of lines.map((line) => clip(line, proofCommentBounds.lineCharacters * 4))) {
    if (used + line.length + 1 > room) {
      kept.push(...(fenced ? cut : cut.slice(1)));
      break;
    }
    kept.push(line);
    used += line.length + 1;
    if (line.startsWith("```")) fenced = !fenced;
  }
  return [...kept, ...footer.map((line) => clip(line))].join("\n");
};

const pendingLine = (head: string) => `<!-- executor-proof-pending ${JSON.stringify({ head })} -->`;

export const readPendingHead = (body: string) =>
  /<!-- executor-proof-pending \{"head":"([0-9a-f]{40})"\} -->/u.exec(body)?.[1];

export const noVerdictStatusOf = (message: string) =>
  clip(`No verdict: ${notRunSummaryOf(message)}`, 140);

export const renderNoVerdictComment = (input: {
  readonly marker: string;
  readonly head: string;
  readonly runUrl: string;
  readonly message: string;
  readonly previous: ProofCommentState | undefined;
}) => {
  const lines = [
    input.marker,
    ...(input.previous === undefined ? [] : [stateLine(input.previous)]),
    `### ⚪ No verdict for \`${short(input.head)}\``,
    "",
    `${clip(notRunSummaryOf(input.message), 600)}, so nothing about this commit was judged or compared ([run](${input.runUrl})).`,
    "",
    clip(input.message, 3000),
    "",
    `This is neither a pass nor a fail and not a reason to change code: ${notRunNext}.`,
  ];
  if (input.previous !== undefined)
    lines.push(
      "",
      `The last proof was for \`${short(input.previous.head)}\` (${input.previous.verdict}) and is outdated. It is not repeated here so it cannot be read as the current result: [its viewer](${input.previous.url}).`,
    );
  return lines.join("\n");
};

export const renderPendingComment = (input: {
  readonly marker: string;
  readonly head: string;
  readonly runUrl: string;
  readonly previous: ProofCommentState | undefined;
}) => {
  const lines = [
    input.marker,
    ...(input.previous === undefined ? [] : [stateLine(input.previous)]),
    pendingLine(input.head),
    `### ⏳ Proof pending for \`${short(input.head)}\``,
    "",
    `The pipeline is building proof for \`${short(input.head)}\` ([run](${input.runUrl})).`,
  ];
  if (input.previous !== undefined)
    lines.push(
      "",
      `The last proof was for \`${short(input.previous.head)}\` (${input.previous.verdict}) and is outdated. It is not repeated here so it cannot be read as the current result: [its viewer](${input.previous.url}).`,
    );
  return lines.join("\n");
};

const blockingFailures = (gate: ManifestGate) =>
  gate.steps.filter((step) => step.blocking && step.outcome !== "passed").length;

const failedAdmissions = (gate: ManifestGate) =>
  gate.admissions.byState
    .filter((entry) => entry.state === "failed" || entry.state === "unfinishable")
    .reduce((total, entry) => total + entry.count, 0);

const gateStatus = (manifest: ProofManifest, gate: ManifestGate) => {
  const review = needsOwnerReview(manifest)
    ? `; needs its owner's review: ${ownerReviewTopics(manifest).join(", ")}`
    : "";
  const causes = [
    ...(blockingFailures(gate) > 0
      ? [`${blockingFailures(gate)} step${blockingFailures(gate) === 1 ? "" : "s"} failed`]
      : []),
    ...(failedAdmissions(gate) > 0
      ? [`${failedAdmissions(gate)} admission${failedAdmissions(gate) === 1 ? "" : "s"} failed`]
      : []),
    ...(gate.admissions.openCount - failedAdmissions(gate) > 0
      ? [
          `${gate.admissions.openCount - failedAdmissions(gate)} admission${gate.admissions.openCount - failedAdmissions(gate) === 1 ? "" : "s"} still to earn`,
        ]
      : []),
  ];
  return {
    state: gate.verdict === "pass" ? ("success" as const) : ("failure" as const),
    description:
      gate.verdict === "pass"
        ? `Passed: ${manifest.counts.passed} of ${manifest.counts.planned} proven, ${gate.stepCount} steps passed${manifest.counts.evidenceMissing > 0 ? `, ${manifest.counts.evidenceMissing} without evidence` : ""}${review}`
        : `Failed: ${causes.length === 0 ? "see the run" : causes.join(", ")}${review}`,
  };
};

export const proofStatus = (manifest: ProofManifest) => {
  if (manifest.verdictFrom === "gate" && manifest.gate !== undefined)
    return gateStatus(manifest, manifest.gate);
  const { counts, verdict } = manifest;
  const reason = verdictReason(manifest);
  const description =
    verdict === "pass" && counts.planned === 0
      ? `Passed: no journeyed behavior affected; ${manifest.checks.length} checks passed`
      : verdict === "inconclusive" && reason !== undefined
        ? "Inconclusive: the change touches proof code; needs its owner's review"
        : verdict === "pass"
          ? `Passed: ${counts.passed} of ${counts.planned} proven`
          : verdict === "fail"
            ? `Failed: ${counts.failed} of ${counts.planned} failed`
            : `Inconclusive: ${counts.planned - counts.passed} of ${counts.planned} not proven`;
  return { state: verdict === "pass" ? ("success" as const) : ("failure" as const), description };
};

const gateSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const renderGateSection = (gate: ManifestGate) => {
  const lines = [
    "",
    `#### ${gate.verdict === "pass" ? "✅" : "❌"} Gate ${gate.verdict === "pass" ? "passed" : "failed"} · ${gate.stepCount - gate.failingStepCount} of ${gate.stepCount} steps passed · ${gateSeconds(gate.totalMs)}`,
  ];
  if (gate.tests !== undefined)
    lines.push(
      "",
      clip(
        `Tests: ${gate.tests.passed} passed, ${gate.tests.failed} failed in ${gate.tests.files} files · seed \`${gate.tests.seed}\` · replay all: \`${gate.tests.replay}\``,
      ),
    );
  if (gate.admissions.byState.length > 0)
    lines.push(
      "",
      `Admission: ${gate.admissions.byState.map((entry) => `${entry.count} ${entry.state}`).join(", ")}`,
      ...bounded(
        gate.admissions.open,
        (admission) =>
          `- ${admission.kind} \`${escapeCell(clip(admission.journey ?? admission.file, 160))}\`: **${admission.state}** · ${admission.done} of ${admission.units} units finished${admission.failedRuns > 0 ? ` · ${admission.failedRuns} failed runs` : ""}`,
        () => "",
      ).filter((line) => line !== ""),
      ...(gate.admissions.openCount >
      Math.min(gate.admissions.open.length, proofCommentBounds.listed)
        ? [
            `- and ${gate.admissions.openCount - Math.min(gate.admissions.open.length, proofCommentBounds.listed)} more; the job summary lists every one`,
          ]
        : []),
    );
  for (const side of gate.journeys)
    lines.push(
      "",
      `Journeys on ${side.side === "after" ? "head" : "base"} \`${short(side.commit)}\`: ${side.passed} of ${side.total} passed on ${side.machines} machine${side.machines === 1 ? "" : "s"}, slowest run ${gateSeconds(side.slowestRunMs)}`,
    );
  const guidance = [
    ...gate.steps.flatMap((step) => [
      `✗ ${step.title} (${step.outcome === "not-run" ? "not run" : "FAIL"}${step.blocking ? "" : ", does not fail the gate"})`,
      ...(step.next === undefined ? [] : [`  next: ${step.next}`]),
    ]),
    ...(gate.tests?.failures ?? []).flatMap((failure) => [
      `✗ test ${failure.file} › ${failure.name}`,
      ...(failure.error === "" ? [] : [`  ${failure.error}`]),
      `  replay: ${failure.replay}`,
    ]),
  ];
  if (guidance.length > 0)
    lines.push(
      "",
      "```",
      ...bounded(
        guidance,
        (line) => line,
        (hidden) => `… and ${hidden} more lines in the job summary`,
        proofCommentBounds.listed * 3,
      ),
      "```",
    );
  if (gate.steps.length > 0)
    lines.push(
      "",
      "| | Step | Time | Reproduce |",
      "|---|---|---|---|",
      ...bounded(
        gate.steps,
        (step) =>
          `| ${step.outcome === "not-run" ? "⚪" : "❌"} | ${escapeCell(clip(step.title, 120))} | ${gateSeconds(step.durationMs)} | \`${escapeCell(clip(step.reproduce, 200))}\` |`,
        () => "",
      ).filter((line) => line !== ""),
      ...(gate.failingStepCount > gate.steps.length
        ? [`| | and ${gate.failingStepCount - gate.steps.length} more | | |`]
        : []),
    );
  return lines;
};
