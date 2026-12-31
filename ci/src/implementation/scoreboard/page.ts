import { createHash } from "node:crypto";
import { flakyTests, measuresWatchedWithoutATarget } from "../../contracts/requirements.ts";
import {
  durationRequirements,
  firstAttemptShareOf,
  flakyEventsOf,
  daysShown,
  minimumDaysForTrend,
  minimumRunsForSlowDay,
  minimumRunsPerDayForTrend,
  repeatedInputsOf,
  runOutcomeCounts,
  samplesOf,
  summaryOf,
  trendOf,
  typicalAndSlowest,
  type Attempt,
  type RunOutcome,
  type ScoredRequirement,
  type FlakyEvent,
  type Observation,
  type Origin,
  type RecordedSource,
  type Sample,
  type Step,
  type StoredSource,
  type Summary,
} from "../../contracts/scoreboard.ts";
import { scoreboardLimits, scoreboardSourcesPrefix } from "../../contracts/scoreboard-store.ts";
import { adapt, type Adapted } from "./adapters.ts";

export type Board = {
  readonly generatedAt: string;
  readonly sources: ReadonlyArray<RecordedSource>;
  readonly samples: ReadonlyArray<Sample>;
  readonly observations: ReadonlyArray<Observation>;
  readonly events: ReadonlyArray<FlakyEvent>;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly outcomes: ReadonlyArray<RunOutcome>;
  readonly refused: ReadonlyArray<{ readonly source: RecordedSource; readonly why: string }>;
};

export const boardFrom = (adapted: Adapted, generatedAt: string): Board => ({
  generatedAt,
  sources: adapted.sources,
  samples: samplesOf(adapted.candidates),
  observations: adapted.observations,
  events: flakyEventsOf(adapted.observations, adapted.watched),
  attempts: adapted.attempts,
  outcomes: adapted.outcomes,
  refused: adapted.refused,
});

export const boardOf = (sources: Iterable<StoredSource>, generatedAt: string): Board =>
  boardFrom(adapt(sources), generatedAt);

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const day = (iso: string) => `${Number(iso.slice(8, 10))} ${months[Number(iso.slice(5, 7)) - 1]}`;
const dayYear = (iso: string) => `${day(iso)} ${iso.slice(0, 4)}`;
const clock = (iso: string) => `${iso.slice(11, 16)} UTC`;
const span = (from: string, to: string) =>
  day(from) === day(to)
    ? dayYear(from)
    : from.slice(0, 7) === to.slice(0, 7)
      ? `${Number(from.slice(8, 10))}–${dayYear(to)}`
      : `${day(from)} to ${dayYear(to)}`;

const inSeconds = (requirement: ScoredRequirement) => requirement.maxMinutes <= 2;

const amount = (requirement: ScoredRequirement, seconds: number) =>
  inSeconds(requirement) && seconds < 300
    ? `${seconds >= 100 ? Math.round(seconds) : Math.round(seconds * 10) / 10} s`
    : `${(seconds / 60).toFixed(1)} min`;

const plainSeconds = (seconds: number) =>
  seconds >= 120
    ? `${Math.floor(seconds / 60)} min ${String(Math.round(seconds % 60)).padStart(2, "0")} s`
    : `${seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 10) / 10} s`;

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const longestText = 200;
const longestDetail = 2000;
const clipped = (text: string, longest = longestText) =>
  text.length > longest ? `${text.slice(0, longest)}…` : text;

const linked = (url: string, label: string) => {
  const href = escape(url);
  const text = escape(clipped(label));
  return href.length > longestDetail ? text : `<a href="${href}">${text}</a>`;
};

const latestLast = (values: ReadonlyArray<string>) =>
  [...new Set(values.toReversed())].toReversed();

const newestWithin = (oldestFirst: ReadonlyArray<string>, bytes: number) => {
  const kept: Array<string> = [];
  let used = 0;
  for (const item of oldestFirst.toReversed()) {
    const size = Buffer.byteLength(item);
    if (used + size > bytes) break;
    kept.push(item);
    used += size;
  }
  return { kept: kept.toReversed(), unlisted: oldestFirst.length - kept.length };
};

const frontPageBytes = { events: 1536 * 1024, list: 256 * 1024, words: 48 * 1024 } as const;

const unlistedNote = (unlisted: number) =>
  unlisted === 0
    ? ""
    : `<p class="note quiet">${unlisted.toLocaleString("en-US")} older not listed, to keep this page small enough for its store. Their records are kept there under <code>${scoreboardSourcesPrefix}</code>.</p>`;

const runAnchor = (sample: Sample) => {
  const name = sample.run.replace(/[^A-Za-z0-9]+/gu, "-");
  return name !== sample.run || name.length > longestText
    ? `run-${name.slice(0, longestText)}-${createHash("sha256").update(sample.run).digest("hex").slice(0, 16)}`
    : `run-${name}`;
};
const newestRunsPage = (requirement: ScoredRequirement) => `runs/${requirement.id}.html`;
type HrefOf = (sample: Sample) => string | undefined;

const originText = (origin: Origin) =>
  `${escape(origin.file)}${origin.row === undefined ? "" : `, ${escape(origin.row)}`}`;

const importedMark = (origin: Origin) =>
  origin.imported === "from-report-table"
    ? `<span class="tag">imported from a report's table</span>`
    : origin.imported === "from-research-log"
      ? `<span class="tag">from a research log</span>`
      : "";

const links = (sample: {
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
}) => sample.links.map((link) => linked(link.url, link.label)).join(" · ");

type Old = ScoredRequirement["replacedProcessBaseline"];

const verdictOf = (requirement: ScoredRequirement, now: Summary | undefined) => {
  const limit = requirement.maxMinutes * 60;
  if (now === undefined) return { mark: "none", word: "Not measured yet" } as const;
  if (now.overLimit > 0)
    return { mark: "over", word: `${count(now.overLimit, "run")} at or over the limit` } as const;
  if (now.slowestSeconds >= limit * 0.8)
    return { mark: "near", word: "Inside the limit, close to it" } as const;
  return { mark: "inside", word: "Inside the limit in every counted run" } as const;
};

const scaleOf = (requirement: ScoredRequirement, old: Old, now: Summary | undefined) => {
  const limit = requirement.maxMinutes * 60;
  const candidates = [limit, old.p90Minutes * 60, now?.slowDaySeconds ?? now?.slowestSeconds ?? 0];
  return Math.max(...candidates) * 1.12;
};

const bar = (
  requirement: ScoredRequirement,
  label: string,
  scale: number,
  typical: number,
  slowDay: number | null,
  slowest: number,
  kind: "old" | "new",
) => {
  const at = (seconds: number) => `${Math.min(100, (seconds / scale) * 100).toFixed(2)}%`;
  const limit = requirement.maxMinutes * 60;
  const off = slowest > scale;
  return `<div class="bar ${kind}"><div class="who">${label}</div><div class="track">
<i class="limit" style="left:${at(limit)}"></i>
${slowDay === null ? "" : `<i class="slow" style="width:${at(slowDay)}"></i>`}
<i class="typ" style="width:${at(typical)}"></i>
${off ? "" : `<i class="max" style="left:${at(slowest)}"></i>`}
</div>${off ? `<div class="far">slowest ${escape(amount(requirement, slowest))} →</div>` : ""}</div>`;
};

const chart = (requirement: ScoredRequirement, now: Summary | undefined) => {
  const old = requirement.replacedProcessBaseline;
  const scale = scaleOf(requirement, old, now);
  const limit = requirement.maxMinutes * 60;
  return `<div class="chart">
${bar(requirement, "Before", scale, old.p50Minutes * 60, old.p90Minutes * 60, old.maxMinutes * 60, "old")}
${now === undefined ? `<div class="bar"><div class="who">Now</div><div class="track empty"><i class="limit" style="left:${((limit / scale) * 100).toFixed(2)}%"></i><span>not measured yet</span></div></div>` : bar(requirement, "Now", scale, now.typicalSeconds, now.slowDaySeconds, now.slowestSeconds, "new")}
<div class="axis"><span class="limit-label" style="left:${((limit / scale) * 100).toFixed(2)}%">limit ${escape(amount(requirement, limit))}</span></div>
</div>`;
};

const figures = (
  requirement: ScoredRequirement,
  now: Summary | undefined,
  pair: ReturnType<typeof typicalAndSlowest>,
  hrefOf: HrefOf,
) => {
  const old = requirement.replacedProcessBaseline;
  const cell = (value: string, href?: string) =>
    `<td>${href === undefined ? value : `<a href="${href}">${value}</a>`}</td>`;
  return `<table class="figs"><thead><tr><th></th><th>Typical</th><th>Slow day</th><th>Slowest</th><th>Runs</th></tr></thead><tbody>
<tr><th>Before</th>${cell(amount(requirement, old.p50Minutes * 60))}${cell(amount(requirement, old.p90Minutes * 60))}${cell(amount(requirement, old.maxMinutes * 60))}<td>${old.sampleSize}<span class="when">${escape(span(old.from, old.to))}</span></td></tr>
${
  now === undefined || pair === undefined
    ? `<tr><th>Now</th><td colspan="4" class="quiet">not measured yet</td></tr>`
    : `<tr class="now"><th>Now</th>${cell(amount(requirement, now.typicalSeconds), hrefOf(pair.typical))}${cell(now.slowDaySeconds === null ? `<span class="quiet">too few</span>` : amount(requirement, now.slowDaySeconds))}${cell(amount(requirement, now.slowestSeconds), hrefOf(pair.slowest))}<td><a href="${newestRunsPage(requirement)}">${now.runs}</a><span class="when">${escape(span(now.from, now.to))}</span></td></tr>`
}
</tbody></table>`;
};

const stepRows = (steps: ReadonlyArray<Step>, total: number) => {
  const timed = steps.filter((entry) => entry.startSeconds !== null && entry.within === null);
  const end = Math.max(total, ...timed.map((entry) => entry.startSeconds! + entry.seconds));
  const rows = timed
    .map((entry) => {
      const left = (entry.startSeconds! / end) * 100;
      const width = Math.max(0.6, (entry.seconds / end) * 100);
      const inner = steps.filter((other) => other.within === entry.name);
      const nested =
        inner.length === 0
          ? ""
          : `<details class="inner"><summary>${count(inner.length, "step")} inside, not placed in time</summary><ul>${inner
              .toSorted((left, right) => right.seconds - left.seconds)
              .map(
                (other) =>
                  `<li><span>${escape(other.name)}</span><b>${plainSeconds(other.seconds)}</b></li>`,
              )
              .join("")}</ul></details>`;
      return `<li><span class="sname">${escape(entry.name)}</span><div class="lane"><i style="left:${left.toFixed(2)}%;width:${Math.min(width, 100 - left).toFixed(2)}%"></i></div><b>${plainSeconds(entry.seconds)}</b>${nested}</li>`;
    })
    .join("");
  const loose = steps.filter(
    (entry) =>
      entry.startSeconds === null &&
      (entry.within === null || !timed.some((other) => other.name === entry.within)),
  );
  const looseList =
    loose.length === 0
      ? ""
      : `<details class="inner"><summary>${count(loose.length, "more step")}, not placed in time</summary><ul>${loose
          .map(
            (other) =>
              `<li><span>${escape(other.name)}</span><b>${plainSeconds(other.seconds)}</b></li>`,
          )
          .join("")}</ul></details>`;
  return `<ol class="gantt">${rows}</ol>${looseList}`;
};

const longestRunBytes = 256 * 1024;
const longestStepsBytes = 64 * 1024;

const stepsShown = (sample: Sample) => {
  const rows = stepRows(sample.steps, sample.seconds);
  return Buffer.byteLength(rows) <= longestStepsBytes
    ? rows
    : `<p class="quiet">This run's ${count(sample.steps.length, "step")} are too long to show here; its record has them.</p>`;
};

const breakdown = (
  requirement: ScoredRequirement,
  sample: Sample,
  label: string,
  hrefOf: HrefOf,
) => {
  const href = hrefOf(sample);
  const title = escape(clipped(sample.title));
  return `<div class="bd"><div class="bdh"><b>${label}</b> ${href === undefined ? title : `<a href="${href}">${title}</a>`}<span>${escape(amount(requirement, sample.seconds))}</span></div>${
    sample.steps.length === 0
      ? `<p class="quiet">This run was recorded without its steps${sample.origin.imported === "from-report-table" ? " (only its total is in the report's table)" : ""}.</p>`
      : stepsShown(sample)
  }</div>`;
};

const excludedLine = (requirement: ScoredRequirement, samples: ReadonlyArray<Sample>) => {
  const groups = new Map<string, Array<Sample>>();
  for (const sample of samples.filter(
    (entry) => entry.requirement === requirement.id && entry.excluded !== null,
  )) {
    const earlier = groups.get(sample.excluded!) ?? [];
    groups.delete(sample.excluded!);
    groups.set(sample.excluded!, [...earlier, sample]);
  }
  if (groups.size === 0) return "";
  const { kept, unlisted } = newestWithin(
    [...groups.entries()].map(([why, group]) => {
      const typical = group.toSorted((left, right) => left.seconds - right.seconds)[
        Math.floor((group.length - 1) / 2)
      ]!;
      const timed = group.every((entry) => entry.seconds > 0);
      return `<li><a href="${newestRunsPage(requirement)}">${count(group.length, "run")}</a> not counted: ${escape(clipped(why).replace(/\.$/u, ""))}${timed ? ` (typical ${escape(amount(requirement, typical.seconds))})` : ""}.</li>`;
    }),
    frontPageBytes.words,
  );
  return `<ul class="notcounted">${kept.join("")}</ul>${unlistedNote(unlisted)}`;
};

const settingWords = (samples: ReadonlyArray<Sample>) => {
  const { kept, unlisted } = newestWithin(
    latestLast(samples.map((sample) => escape(clipped(sample.where)))),
    frontPageBytes.words,
  );
  return `${kept.join("; ")}${unlisted === 0 ? "" : `; and ${unlisted.toLocaleString("en-US")} older`}`;
};

const durationSection = (board: Board, requirement: ScoredRequirement, hrefOf: HrefOf) => {
  const own = board.samples.filter((sample) => sample.requirement === requirement.id);
  const counted = own.filter((sample) => sample.excluded === null);
  const now = summaryOf(requirement.id, board.samples);
  const pair = typicalAndSlowest(requirement.id, board.samples);
  const verdict = verdictOf(requirement, now);
  const old = requirement.replacedProcessBaseline;
  const gaps = latestLast(
    counted.flatMap((sample) => (sample.clockGap === null ? [] : [sample.clockGap])),
  );
  const rehearsalOnly = counted.length > 0 && counted.every((sample) => sample.setting !== "real");
  const trend = trendOf(requirement.id, board.samples);
  const summaryLine =
    now === undefined
      ? `Nothing recorded yet can time this. Before: typical ${amount(requirement, old.p50Minutes * 60)}.`
      : `Typical ${amount(requirement, now.typicalSeconds)} against ${amount(requirement, old.p50Minutes * 60)} before${
          now.slowDaySeconds === null
            ? ""
            : `; a slow day ${amount(requirement, now.slowDaySeconds)} against ${amount(requirement, old.p90Minutes * 60)}`
        }; slowest ${amount(requirement, now.slowestSeconds)}.`;
  return `<section id="${requirement.id}" class="req">
<h2><i class="mark ${verdict.mark}"></i>${escape(requirement.statement)}</h2>
<p class="lead"><b>${escape(verdict.word)}.</b> ${escape(summaryLine)}</p>
${chart(requirement, now)}
<p class="key"><i class="k typ"></i>typical <i class="k slow"></i>slow day: 9 runs in 10 are faster <i class="k max"></i>slowest</p>
${figures(requirement, now, pair, hrefOf)}
${
  now === undefined
    ? ""
    : `<p class="note">Now: ${count(now.runs, "run")} counted, ${settingWords(counted)}.${rehearsalOnly ? " All are rehearsals: no real run has been recorded yet." : ""}${now.runs < minimumRunsForSlowDay ? ` Only ${count(now.runs, "run")}: too few to say what a slow day looks like (that needs ${minimumRunsForSlowDay}).` : ""}</p>`
}
${excludedLine(requirement, board.samples)}
${
  pair === undefined
    ? ""
    : `<details class="where"><summary>Where the time goes</summary>${breakdown(requirement, pair.typical, "Typical", hrefOf)}${pair.slowest === pair.typical ? "" : breakdown(requirement, pair.slowest, "Slowest", hrefOf)}${pair.slowest.steps.length > 0 || pair.slowestWithSteps === undefined || pair.slowestWithSteps === pair.typical ? "" : breakdown(requirement, pair.slowestWithSteps, "Slowest with its steps", hrefOf)}</details>`
}
${
  trend === undefined
    ? now === undefined
      ? ""
      : `<p class="note quiet">Change over time: not enough runs yet (needs ${minimumRunsPerDayForTrend} or more on each of ${minimumDaysForTrend} days).</p>`
    : `<div class="trend"><div class="lab">Typical, by day</div>${newestWithin(
        trend.map(
          (entry) =>
            `<div class="tday"><span>${escape(day(entry.day))}</span><div class="lane"><i style="width:${Math.min(100, (entry.typicalSeconds / scaleOf(requirement, old, now)) * 100).toFixed(2)}%"></i></div><b>${escape(amount(requirement, entry.typicalSeconds))}</b><em>${count(entry.runs, "run")}</em></div>`,
        ),
        frontPageBytes.words,
      ).kept.join("")}</div>`
}
<details class="clock"><summary>How it is timed</summary><p>From <b>${escape(requirement.clock.starts.replace(/\.$/u, "").toLowerCase())}</b> to <b>${escape(requirement.clock.stops.replace(/\.$/u, "").replace(/^./u, (first) => first.toLowerCase()))}</b>.</p>${newestWithin(
    gaps.map((gap) => `<p>${escape(clipped(gap))}</p>`),
    frontPageBytes.words,
  ).kept.join(
    "",
  )}<p>Before: the old process, measured over ${escape(span(old.from, old.to))} (<code>ci/src/contracts/requirements.ts</code>, method in <code>deliverables-and-baselines.md</code> §5).</p></details>
</section>`;
};

const observationText = (observation: Observation) =>
  `<b class="${observation.outcome}">${observation.outcome}</b> in ${linked(observation.run.url, observation.run.label)}, ${escape(day(observation.at))} ${escape(clock(observation.at))}`;

const eventItem = (event: FlakyEvent) => {
  const detail = event.second.detail ?? event.first.detail ?? "";
  return `<li class="${event.counted ? "counted" : "rehearsal"}"><div class="ev"><b>${escape(clipped(event.check))}</b><span class="tag">${event.counted ? "counted" : "rehearsal, not counted"}</span></div>
<div class="ein">on ${escape(clipped(event.input))}</div>
<div>${observationText(event.first)}</div><div>${observationText(event.second)}</div>
${detail === "" ? "" : `<div class="ein">${escape(clipped(detail, longestDetail))}</div>`}
<div class="ein">Found by ${event.foundBy === "flake-watch" ? "the daily flake watch, which reruns every step without reusing results" : "comparing two gate runs of the same inputs"}. ${escape(clipped(event.why, longestDetail))}</div></li>`;
};

const flakySection = (board: Board) => {
  const old = flakyTests.replacedProcessBaseline;
  const counted = board.events.filter((event) => event.counted);
  const repeated = repeatedInputsOf(board.observations);
  const checks = new Set<string>();
  for (const observation of board.observations) checks.add(observation.check);
  const mark = counted.length > 0 ? "over" : repeated === 0 ? "none" : "inside";
  const lead =
    counted.length > 0
      ? `<b>${count(counted.length, "flaky result")}.</b>`
      : repeated === 0
        ? "<b>Nothing to compare yet.</b> No check has run twice on the same inputs, so nothing could disagree."
        : `<b>No flaky result counted.</b> ${repeated === 1 ? "Once" : `${repeated.toLocaleString("en-US")} times`} a check ran again on inputs it had already run on, and it agreed with itself every time.`;
  const events = newestWithin(board.events.map(eventItem), frontPageBytes.events);
  return `<section id="${flakyTests.id}" class="req">
<h2><i class="mark ${mark}"></i>${escape(flakyTests.statement)}</h2>
<p class="lead">${lead}</p>
<table class="figs two"><tbody>
<tr><th>Before</th><td>${old.events} of ${old.sampleSize.toLocaleString("en-US")} runs failed, then passed on a re-run of the same commit (about 1 in 20)<span class="when">${escape(span(old.from, old.to))}</span></td></tr>
<tr class="now"><th>Now</th><td>${count(counted.length, "event")} counted${board.events.length > counted.length ? `, ${board.events.length - counted.length} more in rehearsals` : ""}; ${count(board.observations.length, "result")} of ${count(checks.size, "check")} compared${
    board.observations.length === 0
      ? ""
      : `<span class="when">${escape(
          span(
            board.observations.reduce((first, { at }) => (at < first ? at : first), "\uffff"),
            board.observations.reduce((last, { at }) => (at > last ? at : last), ""),
          ),
        )}</span>`
  }</td></tr>
</tbody></table>
${
  board.events.length === 0
    ? ""
    : `<ol class="events">${events.kept.join("")}</ol>${unlistedNote(events.unlisted)}`
}
<details class="clock"><summary>What counts</summary><p>${escape(flakyTests.countedEvent)}</p><p>Same inputs means the same gate step key (tree, command and toolchain) for a check or test step, and for a journey the same product commit, the same journey code and the same isolation. An event counts when either of its two runs is a real one, a pull request or main; one between two rehearsal runs on a work branch is listed but not counted.</p></details>
</section>`;
};

const watchedSection = (board: Board) => {
  const rows = measuresWatchedWithoutATarget.map((measure) => {
    const share = firstAttemptShareOf(
      measure.id === "main-first-attempt-green"
        ? "main-first-attempt-green"
        : "release-first-attempt",
      board.attempts,
    );
    const attempts = newestWithin(
      share.attempts
        .toSorted((left, right) => left.at.localeCompare(right.at))
        .map(
          (attempt) =>
            `<li><span>${linked(attempt.run.url, attempt.subject)} ${escape(clipped(attempt.detail))}</span><b>${attempt.firstAttempt ? "yes" : "no"}</b></li>`,
        ),
      frontPageBytes.list,
    );
    const now =
      share.total === 0
        ? `<span class="quiet">Not measured yet: ${measure.id === "main-first-attempt-green" ? "no gate run on main recorded" : "no release recorded"}.</span>`
        : `${share.firstAttempt} of ${share.total}${share.setting === "rehearsal" ? " rehearsals" : ""}<details class="inner"><summary>which</summary><ul>${attempts.kept.join("")}</ul>${unlistedNote(attempts.unlisted)}</details>`;
    return `<tr><th colspan="2" class="stmt">${escape(measure.statement)}</th></tr><tr><th>Before</th><td>${escape(measure.replacedProcessBaseline.value)}<span class="when">${escape(span(measure.replacedProcessBaseline.from, measure.replacedProcessBaseline.to))}</span></td></tr><tr class="now"><th>Now</th><td>${now}</td></tr>`;
  });
  return `<section id="watched" class="req"><h2>Watched, with no target</h2><table class="figs two"><tbody>${rows.join("")}</tbody></table></section>`;
};

const outcomeWords: Readonly<Record<RunOutcome["kind"], string>> = {
  "no verdict":
    "Runs with no verdict: nothing about the commit was judged, so they are neither failed verdicts nor late ones, and the two requirements above leave them out.",
  "proof not stored":
    "Runs whose verdict stands but whose proof was not stored, by why it was not.",
  "evidence not downloaded":
    "Runs whose proof was stored without the evidence of some journey machines, because GitHub could not return it.",
  "Cloud worker died":
    "Cloud workers that died during a run: on the head side the run failed for it, on the base side the proof waited for its owner.",
};

const causeItem = (cause: ReturnType<typeof runOutcomeCounts>[number]["causes"][number]) => {
  const runs = newestWithin(
    cause.outcomes.map((outcome) => linked(outcome.run.url, outcome.run.label)),
    frontPageBytes.list / 8,
  );
  return `<li><span>${escape(clipped(cause.cause))}: ${runs.kept.join(", ")}${runs.unlisted === 0 ? "" : ` and ${runs.unlisted.toLocaleString("en-US")} more`}</span><b>${cause.runs}</b></li>`;
};

const outcomesSection = (board: Board) => {
  const rows = runOutcomeCounts(
    board.outcomes.toSorted((left, right) => left.at.localeCompare(right.at)),
  ).map((entry) => {
    const causes = newestWithin(
      entry.causes
        .toSorted((left, right) =>
          left.outcomes.at(-1)!.at.localeCompare(right.outcomes.at(-1)!.at),
        )
        .map(causeItem),
      frontPageBytes.list,
    );
    return `<tr><th colspan="2" class="stmt">${escape(outcomeWords[entry.kind])}</th></tr><tr class="now"><th>${escape(entry.kind)}</th><td>${
      entry.runs === 0
        ? `<span class="quiet">None recorded.</span>`
        : `${count(entry.runs, "run")}<details class="inner"><summary>by cause</summary><ul>${causes.kept.join("")}</ul>${unlistedNote(causes.unlisted)}</details>`
    }</td></tr>`;
  });
  return `<section id="outcomes" class="req"><h2>Counted on their own</h2><table class="figs two"><tbody>${rows.join("")}</tbody></table></section>`;
};

const kindWords: Readonly<Record<StoredSource["kind"], string>> = {
  "gate-report": "gate reports, as the gate's final job wrote them",
  "gate-research-log": "gate runs timed by hand around each push (round one)",
  "deploy-record": "deploy records, as the deploy command wrote them",
  "deploy-research-log": "trial deploys from a machine kept running",
  "forge-jobs": "the forge's job timings for those deploys",
  "release-record": "release records, as the release pipeline wrote them",
  "flake-event": "flake watch disagreements",
  "report-table": "rows read from a table in a report",
};

const sourcesSection = (board: Board) => {
  const groups = new Map<StoredSource["kind"], Array<RecordedSource>>();
  for (const source of board.sources)
    groups.set(source.kind, [...(groups.get(source.kind) ?? []), source]);
  const folders = (group: ReadonlyArray<RecordedSource>) =>
    [
      ...new Set(
        group.map((source) =>
          source.origin.file.replace(/ \(.*\)$/u, "").replace(/\/[^/]*$/u, "/"),
        ),
      ),
    ].slice(0, 3);
  return `<section id="sources" class="req"><h2>Where these numbers come from</h2>
<p class="note">Every figure is computed from the records below each time the page is built; nothing is typed in except the old process's figures, which come from <code>ci/src/contracts/requirements.ts</code>. Gate reports and flake watch disagreements count if they were filed in the last ${daysShown} days; older ones are kept in the store under <code>${scoreboardSourcesPrefix}</code>.</p>
<ul class="srcs">${[...groups.entries()]
    .map(
      ([kind, group]) =>
        `<li><b>${count(group.length, "record")}</b> ${escape(kindWords[kind])}${importedMark(group[0]!.origin)}<span class="path">${folders(
          group,
        )
          .map((folder) => escape(clipped(folder)))
          .join(", ")}</span></li>`,
    )
    .join("")}</ul>
${
  board.refused.length === 0
    ? ""
    : `<p class="note warn">${count(board.refused.length, "record")} could not be read and ${board.refused.length === 1 ? "is" : "are"} left out: ${board.refused
        .slice(0, 5)
        .map((entry) => `${escape(clipped(entry.source.id))} (${escape(clipped(entry.why))})`)
        .join("; ")}.</p>`
}
</section>`;
};

const overview = (board: Board) => {
  const items = durationRequirements.map((requirement) => {
    const now = summaryOf(requirement.id, board.samples);
    const verdict = verdictOf(requirement, now);
    const old = requirement.replacedProcessBaseline;
    return `<li><a href="#${requirement.id}"><i class="mark ${verdict.mark}"></i><span>${escape(requirement.statement.replace(/\.$/u, ""))}</span><b>${now === undefined ? "not measured" : `${escape(amount(requirement, now.typicalSeconds))}`}</b><em>was ${escape(amount(requirement, old.p50Minutes * 60))}</em></a></li>`;
  });
  const counted = board.events.filter((event) => event.counted).length;
  const repeated = repeatedInputsOf(board.observations);
  items.push(
    `<li><a href="#${flakyTests.id}"><i class="mark ${counted > 0 ? "over" : repeated === 0 ? "none" : "inside"}"></i><span>${escape(flakyTests.statement.replace(/\.$/u, ""))}</span><b>${counted} flaky</b><em>was ${flakyTests.replacedProcessBaseline.events} in ${flakyTests.replacedProcessBaseline.sampleSize.toLocaleString("en-US")} runs</em></a></li>`,
  );
  return `<ul class="overview">${items.join("")}</ul><p class="key small"><span><i class="mark inside"></i> every run inside the limit</span><span><i class="mark near"></i> close to it</span><span><i class="mark over"></i> some runs over</span><span><i class="mark none"></i> not measured</span></p><p class="note">Figures are the typical run now, against the old process. Rehearsals count until real runs exist.</p>`;
};

const css = `
:root { color-scheme: light dark;
  --bg:#ffffff; --fg:#131316; --muted:#6a6a76; --faint:#9494a0; --line:#ececf0; --soft:#f6f6f8;
  --green:#12855a; --red:#c0362c; --amber:#8a5a00; --warn-bg:#fcf5e1;
  --old:#b9b9c4; --old-soft:#e4e4ea; --new:#2f6fdb; --new-soft:#bcd2f7; --limit:#c0362c;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
@media (prefers-color-scheme: dark) { :root {
  --bg:#0b0b0d; --fg:#ececf0; --muted:#9c9ca8; --faint:#6f6f7a; --line:#232329; --soft:#141418;
  --green:#3ecf8e; --red:#f47067; --amber:#dba63c; --warn-bg:rgba(219,166,60,.10);
  --old:#5c5c68; --old-soft:#2c2c34; --new:#6ea0ff; --new-soft:#26406e; --limit:#f47067; } }
* { box-sizing: border-box; }
html { background: var(--bg); -webkit-text-size-adjust: 100%; }
body { margin: 0 auto; max-width: 860px; padding: 18px 20px 56px; color: var(--fg);
  font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration-color: var(--faint); text-underline-offset: 3px; }
h1 { margin: 6px 0 4px; font-size: 21px; line-height: 1.25; font-weight: 650; letter-spacing: -0.015em; }
.meta { margin: 0 0 18px; font-size: 13px; color: var(--muted); }
h2 { display: flex; align-items: baseline; gap: 9px; margin: 0 0 6px; font-size: 16px; line-height: 1.35; font-weight: 650; }
section.req { padding: 20px 0; border-top: 1px solid var(--line); }
.mark { flex: none; display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: var(--faint); transform: translateY(-1px); }
.mark.inside { background: var(--green); } .mark.near { background: var(--amber); } .mark.over { background: var(--red); }
.mark.none { background: transparent; border: 2px solid var(--faint); }
p { margin: 0 0 8px; text-wrap: pretty; }
.lead { margin-bottom: 12px; }
.note { font-size: 13px; color: var(--muted); }
.quiet { color: var(--faint); }
.warn { padding: 8px 10px; border-radius: 8px; background: var(--warn-bg); color: var(--fg); }
code { padding: 1px 4px; border-radius: 4px; background: var(--soft); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
.overview { list-style: none; margin: 0; padding: 0; }
.overview a { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto auto; align-items: baseline; column-gap: 10px; padding: 7px 0; text-decoration: none; border-top: 1px solid var(--line); }
.overview li:first-child a { border-top: 0; }
.overview b { font-variant-numeric: tabular-nums; font-weight: 650; white-space: nowrap; }
.overview em { font-style: normal; color: var(--muted); font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums; min-width: 78px; text-align: right; }
.key { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 6px 0 10px; font-size: 12px; color: var(--muted); }
.key.small { margin-top: 4px; gap: 4px 14px; }
.key .mark { width: 8px; height: 8px; margin-right: 3px; }
.k { display: inline-block; width: 14px; height: 8px; border-radius: 2px; margin-right: -6px; }
.k.typ { background: var(--new); } .k.slow { background: var(--new-soft); } .k.max { width: 2px; height: 12px; background: var(--fg); }
.chart { margin: 4px 0 0; }
.bar { display: grid; grid-template-columns: 56px minmax(0, 1fr) 118px; align-items: center; column-gap: 10px; margin: 5px 0; }
.bar .far { font-size: 12px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.bar .who { font-size: 12.5px; font-weight: 600; color: var(--muted); }
.track { position: relative; height: 18px; border-radius: 4px; background: var(--soft); }
.track i { position: absolute; top: 0; bottom: 0; left: 0; border-radius: 4px; }
.old .typ { background: var(--old); } .old .slow { background: var(--old-soft); }
.new .typ { background: var(--new); } .new .slow { background: var(--new-soft); }
.track .max { width: 2px; top: -3px; bottom: -3px; border-radius: 1px; background: var(--fg); }
.track .limit { width: 0; top: -6px; bottom: -6px; border-left: 2px dashed var(--limit); border-radius: 0; z-index: 1; }
.track.empty span { position: absolute; left: 8px; top: 0; font-size: 12px; line-height: 18px; color: var(--faint); }
.axis { position: relative; height: 16px; margin: 0 128px 0 66px; font-size: 11.5px; color: var(--limit); }
.axis .limit-label { position: absolute; top: 2px; transform: translateX(-50%); white-space: nowrap; font-weight: 600; }
table.figs { width: 100%; border-collapse: collapse; margin: 6px 0 8px; font-variant-numeric: tabular-nums; font-size: 13.5px; }
.figs th, .figs td { padding: 6px 8px 6px 0; text-align: left; vertical-align: top; border-top: 1px solid var(--line); }
.figs thead th { border-top: 0; font-size: 12px; font-weight: 600; color: var(--muted); }
.figs tbody th { width: 64px; font-weight: 600; color: var(--muted); }
.figs tr.now td { font-weight: 600; }
.figs td, .figs thead th { white-space: nowrap; }
.figs.two td, .figs td:last-child { white-space: normal; }
.figs .when { display: block; font-size: 11.5px; font-weight: 400; color: var(--faint); }
.figs.two td { font-weight: 400; }
.figs.two tr.now td { font-weight: 400; }
.figs th.stmt { width: auto; padding-top: 12px; color: var(--fg); }
.notcounted { margin: 0 0 8px; padding-left: 18px; font-size: 13px; color: var(--muted); }
details > summary { cursor: pointer; font-size: 13px; color: var(--muted); }
details > summary::marker { color: var(--faint); }
details.where, details.clock { margin-top: 8px; }
details.where > summary, details.clock > summary { font-weight: 600; }
details.clock p { font-size: 13px; color: var(--muted); max-width: 70ch; }
details.where[open] > summary { margin-bottom: 6px; }
.bd { margin: 8px 0 14px; }
.bdh { display: flex; align-items: baseline; gap: 8px; margin-bottom: 4px; font-size: 13px; }
.bdh a { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.bdh span { margin-left: auto; font-weight: 650; font-variant-numeric: tabular-nums; white-space: nowrap; }
ol.gantt { list-style: none; margin: 0; padding: 0; }
.gantt > li { display: grid; grid-template-columns: minmax(0, 46%) minmax(0, 1fr) 84px; column-gap: 10px; align-items: center; padding: 3px 0; border-top: 1px solid var(--line); font-size: 13px; }
.gantt > li > b { text-align: right; }
.gantt > li > details { grid-column: 1 / -1; }
.gantt b, .inner b { font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.lane { position: relative; height: 8px; border-radius: 3px; background: var(--soft); }
.lane i { position: absolute; top: 0; bottom: 0; border-radius: 3px; background: var(--new); }
details.inner { margin: 4px 0 0; }
details.inner summary { font-size: 12px; }
.inner ul { list-style: none; margin: 4px 0 0; padding: 0 0 0 14px; }
.inner li { display: flex; gap: 10px; justify-content: space-between; font-size: 12.5px; color: var(--muted); padding: 1px 0; }
.inner li span { min-width: 0; overflow-wrap: anywhere; }
.trend { margin: 10px 0 4px; }
.trend .lab { font-size: 12px; font-weight: 600; color: var(--muted); margin-bottom: 2px; }
.tday { display: grid; grid-template-columns: 52px minmax(0, 1fr) 62px 52px; align-items: center; column-gap: 8px; font-size: 12.5px; font-variant-numeric: tabular-nums; }
.tday .lane { margin: 0; height: 8px; }
.tday b { text-align: right; } .tday em { font-style: normal; color: var(--faint); }
ol.events { list-style: none; margin: 8px 0; padding: 0; }
.events li { padding: 9px 0; border-top: 1px solid var(--line); font-size: 13px; }
.events .ev { display: flex; gap: 8px; align-items: baseline; }
.events .ein { color: var(--muted); overflow-wrap: anywhere; }
b.passed { color: var(--green); } b.failed { color: var(--red); }
.tag { display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 6px; background: var(--soft); font-size: 11.5px; font-weight: 600; color: var(--muted); white-space: nowrap; }
.srcs { margin: 0; padding-left: 18px; font-size: 13px; }
.srcs li { margin: 4px 0; }
.srcs .path { display: block; font: 11.5px/1.5 var(--mono); color: var(--faint); overflow-wrap: anywhere; }
.runs { list-style: none; margin: 0; padding: 0; }
.runs > li { border-top: 1px solid var(--line); }
.runs > li:target { background: var(--soft); }
.runs > li > details > summary { display: grid; grid-template-columns: 92px minmax(0, 1fr) auto; column-gap: 10px; padding: 8px 4px; font-size: 13px; color: var(--fg); list-style: none; }
.runs > li > details > summary::-webkit-details-marker { display: none; }
.runs .t { color: var(--muted); font-variant-numeric: tabular-nums; }
.runs .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.runs .s { font-weight: 650; font-variant-numeric: tabular-nums; text-align: right; }
.runs .x .n, .runs .x .s { color: var(--faint); font-weight: 400; }
.runs .body { padding: 0 4px 12px; font-size: 13px; }
.runs .body p { color: var(--muted); }
footer { margin-top: 8px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--muted); }
@media (max-width: 560px) {
  body { padding: 14px 16px 48px; }
  h1 { font-size: 19px; }
  h2 { font-size: 15px; }
  .overview a { grid-template-columns: 14px minmax(0, 1fr) auto; }
  .overview em { grid-column: 2 / -1; text-align: left; min-width: 0; }
  .bar { grid-template-columns: 42px minmax(0, 1fr) 100px; column-gap: 8px; }
  .bar .far { font-size: 11.5px; }
  .gantt > li { grid-template-columns: minmax(0, 1fr) 84px; row-gap: 3px; }
  .gantt > li > .lane { grid-column: 1 / -1; grid-row: 2; }
  .axis { margin: 0 108px 0 50px; }
  .figs th, .figs td { padding-right: 6px; font-size: 12.5px; }
  .figs .when { font-size: 11px; }
  .figs tbody th { width: 52px; }
  .runs > li > details > summary { grid-template-columns: 64px minmax(0, 1fr) auto; }
  .tday { grid-template-columns: 50px minmax(0, 1fr) 54px; }
  .tday span { white-space: nowrap; }
  .tday em { display: none; }
}
`;

const document = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escape(title)}</title><style>${css}</style></head>
<body>${body}</body></html>
`;

const runHead = (requirement: ScoredRequirement, sample: Sample) =>
  `<li id="${runAnchor(sample)}"><details><summary class="${sample.excluded === null ? "" : "x"}"><span class="t">${escape(day(sample.startedAt))} ${escape(sample.startedAt.slice(11, 16))}</span><span class="n">${escape(clipped(sample.title))}</span><span class="s">${sample.seconds > 0 ? escape(amount(requirement, sample.seconds)) : "—"}</span></summary>
<div class="body">`;

const runInFull = (requirement: ScoredRequirement, sample: Sample) =>
  `${runHead(requirement, sample)}
<p>${sample.excluded === null ? "Counted." : `Not counted: ${escape(sample.excluded.replace(/\.$/u, ""))}.`} ${escape(sample.where.replace(/^./u, (first) => first.toUpperCase()))}.${sample.setting === "rehearsal" ? " A rehearsal." : ""}</p>
${sample.steps.length > 0 ? stepsShown(sample) : ""}
${sample.clockGap === null ? "" : `<p>${escape(sample.clockGap)}</p>`}
<p>${links(sample)}</p>
<p>Record: ${originText(sample.origin)} ${importedMark(sample.origin)}${sample.alsoFrom.map((origin) => `<br>Also in: ${originText(origin)} ${importedMark(origin)}`).join("")}</p>
</div></details></li>`;

const runItem = (requirement: ScoredRequirement, sample: Sample) => {
  const full = runInFull(requirement, sample);
  return Buffer.byteLength(full) <= longestRunBytes
    ? full
    : `${runHead(requirement, sample)}
<p>${sample.excluded === null ? "Counted." : "Not counted."} This run is too long to show here. Its record: ${escape(clipped(sample.origin.file))}</p>
</div></details></li>`;
};

type SiteLimits = {
  readonly maxSiteFiles: number;
  readonly runsBytesPerPage: number;
};

const siteLimits: SiteLimits = {
  maxSiteFiles: scoreboardLimits.maxSiteFiles,
  runsBytesPerPage: Math.floor(scoreboardLimits.maxSiteFileBytes * 0.8),
};

type RunsPage = {
  readonly path: string;
  readonly runs: ReadonlyArray<{ readonly sample: Sample; readonly html: string }>;
};

type RunsList = {
  readonly requirement: ScoredRequirement;
  readonly recorded: ReadonlyArray<Sample>;
  readonly pages: ReadonlyArray<RunsPage>;
};

const runsListOf = (
  board: Board,
  requirement: ScoredRequirement,
  runsBytesPerPage: number,
): RunsList => {
  const recorded = board.samples
    .filter((sample) => sample.requirement === requirement.id)
    .toSorted((left, right) => left.startedAt.localeCompare(right.startedAt));
  const pages: Array<Array<RunsPage["runs"][number]>> = [[]];
  let bytes = 0;
  for (const sample of recorded) {
    const html = runItem(requirement, sample);
    const size = Buffer.byteLength(html);
    if (bytes > 0 && bytes + size > runsBytesPerPage) {
      pages.push([]);
      bytes = 0;
    }
    pages.at(-1)!.push({ sample, html });
    bytes += size;
  }
  return {
    requirement,
    recorded,
    pages: pages.map((runs, index) => ({
      path:
        index === pages.length - 1
          ? newestRunsPage(requirement)
          : `runs/${requirement.id}-${index + 1}.html`,
      runs: runs.toReversed(),
    })),
  };
};

const withinPages = (lists: ReadonlyArray<RunsList>, most: number): ReadonlyArray<RunsList> => {
  const kept = lists.map((list) => list.pages.length);
  while (kept.reduce((sum, pages) => sum + pages, 0) > Math.max(most, lists.length))
    kept[kept.indexOf(Math.max(...kept))]! -= 1;
  return lists.map((list, index) => ({ ...list, pages: list.pages.slice(-kept[index]!) }));
};

const renderRuns = ({ requirement, recorded, pages }: RunsList, index: number) => {
  const { runs } = pages[index]!;
  const counted = recorded.filter((sample) => sample.excluded === null).length;
  const unlisted = recorded.length - pages.reduce((sum, page) => sum + page.runs.length, 0);
  const beside = (label: string, page: RunsPage | undefined) =>
    page === undefined ? [] : [`<a href="${page.path.replace(/^runs\//u, "")}">${label}</a>`];
  const newest = runs[0]?.sample.startedAt;
  const oldest = runs.at(-1)?.sample.startedAt;
  const more =
    (pages.length === 1 && unlisted === 0) || newest === undefined || oldest === undefined
      ? ""
      : `<p class="meta">${count(runs.length, "run")} on this page, ${escape(span(oldest, newest))}. ${[...beside("Newer runs", pages[index + 1]), ...beside("Older runs", pages[index - 1])].join(" · ")}</p>`;
  const rest =
    index > 0 || unlisted === 0
      ? ""
      : `<p class="meta">${count(unlisted, "older run")} ${unlisted === 1 ? "is" : "are"} not listed, because the scoreboard is as many pages as its store takes. Their records are kept in the store under <code>${scoreboardSourcesPrefix}</code>.</p>`;
  return document(
    `Runs · ${requirement.statement}`,
    `<p class="meta"><a href="../index.html#${requirement.id}">← Scoreboard</a></p>
<h1>${escape(requirement.statement)}</h1>
<p class="meta">${count(recorded.length, "run")} recorded, ${counted} counted. Newest first, times in UTC; tap a run for its steps and the record it came from.</p>
${more}
<ul class="runs">${runs.map(({ html }) => html).join("")}</ul>
${more}${rest}`,
  );
};

export const renderedFiles = (
  board: Board,
  limits: SiteLimits = siteLimits,
): ReadonlyArray<readonly [string, string]> => {
  const lists = withinPages(
    durationRequirements.map((requirement) =>
      runsListOf(board, requirement, limits.runsBytesPerPage),
    ),
    limits.maxSiteFiles - 1,
  );
  const hrefs = new Map(
    lists.flatMap(({ pages }) =>
      pages.flatMap(({ path, runs }) =>
        runs.map(({ sample }) => [sample, `${path}#${runAnchor(sample)}`] as const),
      ),
    ),
  );
  return [
    ["index.html", renderIndex(board, (sample) => hrefs.get(sample))],
    ...lists.flatMap((list) =>
      list.pages.map(({ path }, index) => [path, renderRuns(list, index)] as const),
    ),
  ];
};

const renderIndex = (board: Board, hrefOf: HrefOf) =>
  document(
    "CI scoreboard",
    `<h1>CI against its four requirements</h1>
<p class="meta">Built ${escape(dayYear(board.generatedAt))}, ${escape(clock(board.generatedAt))}, from ${count(board.sources.length, "recorded run file")}. Tap any figure to see the runs behind it.</p>
${overview(board)}
${durationRequirements.map((requirement) => durationSection(board, requirement, hrefOf)).join("")}
${flakySection(board)}
${watchedSection(board)}
${outcomesSection(board)}
${sourcesSection(board)}
<footer>Rebuilt with <code>bun run ci scoreboard render --records &lt;dir&gt; --out &lt;dir&gt;</code>, the same by hand and in CI.</footer>`,
  );
