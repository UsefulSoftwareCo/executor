import type {
  ReviewChange,
  ReviewCommand,
  ReviewDescription,
  ReviewExchange,
  ReviewJourneyResult,
  ReviewProofItem,
  ReviewRun,
  ReviewVerdict,
} from "../contracts/review.ts";

export interface JourneyEvidence {
  readonly result: ReviewJourneyResult | undefined;
  readonly commands: ReadonlyArray<ReviewCommand>;
  readonly transcript: string | undefined;
  readonly exchanges: ReadonlyArray<ReviewExchange>;
  readonly checkpoints: ReadonlyArray<string>;
  readonly trees: Readonly<Record<string, string>>;
  readonly failureShown: boolean;
}

export interface ReviewInput {
  readonly description: ReviewDescription;
  readonly change: ReviewChange;
  readonly patch: string;
  readonly surfaceDiff: string;
  readonly journeys: Readonly<Record<string, Readonly<Record<string, JourneyEvidence>>>>;
}

export interface RenderedReview {
  readonly html: string;
  readonly verdict: ReviewVerdict;
  readonly gaps: ReadonlyArray<string>;
  readonly failures: ReadonlyArray<string>;
  readonly checkpointImages: ReadonlyArray<{
    readonly run: string;
    readonly journey: string;
    readonly checkpoint: string;
  }>;
}

interface TranscriptBlock {
  readonly command: string;
  readonly notes: ReadonlyArray<string>;
  readonly stdout: ReadonlyArray<string>;
  readonly stderr: ReadonlyArray<string>;
  readonly end: string;
}

export const parseTranscript = (text: string): ReadonlyArray<TranscriptBlock> => {
  const blocks: Array<TranscriptBlock> = [];
  let current:
    | {
        command: string;
        notes: Array<string>;
        stdout: Array<string>;
        stderr: Array<string>;
        end: string;
      }
    | undefined;
  let stream: "stdout" | "stderr" | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("$ ")) {
      current = { command: line.slice(2), notes: [], stdout: [], stderr: [], end: "" };
      blocks.push(current);
      stream = undefined;
    } else if (current === undefined) continue;
    else if (line === "stdout:" || line === "stderr:")
      stream = line === "stdout:" ? "stdout" : "stderr";
    else if (line.startsWith("  ") && stream !== undefined) current[stream].push(line.slice(2));
    else if (line.startsWith("(") && stream === undefined) current.notes.push(line);
    else if (line.startsWith("exit ") || line.startsWith("stopped ")) {
      current.end = line;
      stream = undefined;
    }
  }
  return blocks;
};

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const breakable = (text: string) =>
  escape(text)
    .replace(/(?<![/:])\/(?!\/)/gu, "<wbr>/")
    .replace(/\.(?=[A-Za-z_])/gu, ".<wbr>");

const inline = (text: string) => `<code>${escape(text)}</code>`;

const withCode = (text: string) =>
  escape(text).replace(/`([^`]+)`/gu, (_, code: string) => `<code>${code}</code>`);

export const formatDuration = (milliseconds: number) =>
  milliseconds < 10_000
    ? `${(milliseconds / 1000).toFixed(1)} s`
    : `${Math.round(milliseconds / 1000)} s`;

const formatMinutes = (seconds: number) =>
  seconds % 60 === 0 ? `${seconds / 60} minute${seconds === 60 ? "" : "s"}` : `${seconds} seconds`;

const runOf = (input: ReviewInput, id: string): ReviewRun | undefined =>
  input.change.runs.find((run) => run.id === id);
const assertedRun = (input: ReviewInput) =>
  input.change.runs.find((run) => run.asserted)?.id ?? "after";

const answerFor = (evidence: JourneyEvidence | undefined, path: string) =>
  evidence?.exchanges.find((exchange) => exchange.from === "cli" && exchange.path.endsWith(path));

const fieldOf = (value: unknown, field: string): unknown =>
  value !== null && typeof value === "object" && field in value
    ? (value as Record<string, unknown>)[field]
    : undefined;

const placeholder = /\{(duration|exit|answer|answer-minutes):([^}]+)\}/gu;

const resolveText = (input: ReviewInput, text: string, gaps: Array<string>) => {
  let missing = false;
  const resolved = text.replace(placeholder, (whole, kind: string, argument: string) => {
    const parts = argument.split(":");
    const fail = () => {
      missing = true;
      gaps.push(`Could not read ${whole} from the evidence.`);
      return whole;
    };
    if (kind === "duration" || kind === "exit") {
      const [side, journey, index] = parts;
      const command = input.journeys[side ?? ""]?.[journey ?? ""]?.commands[Number(index ?? "0")];
      if (command === undefined) return fail();
      if (kind === "duration") return formatDuration(command.durationMs);
      return command.stopped ? "still waiting" : `exit ${command.exitCode}`;
    }
    const [journey, path, field] = parts;
    const value = fieldOf(
      answerFor(input.journeys[assertedRun(input)]?.[journey ?? ""], path ?? "")?.response,
      field ?? "",
    );
    if (typeof value !== "number" && typeof value !== "string") return fail();
    return kind === "answer-minutes" && typeof value === "number"
      ? formatMinutes(value)
      : String(value);
  });
  return missing ? undefined : resolved;
};

const shownLines = 14;

const streamBlock = (label: string, lines: ReadonlyArray<string>) => {
  if (lines.length === 0) return "";
  const trimmed = lines.at(0) === "" ? lines.slice(1) : lines;
  const head = trimmed.slice(0, shownLines);
  const rest = trimmed.slice(shownLines);
  const pre = (rows: ReadonlyArray<string>) =>
    `<pre>${rows.map((row) => `<span class="l">${breakable(row) || "&nbsp;"}</span>`).join("")}</pre>`;
  return (
    `<div class="stream">${label}</div>${pre(head)}` +
    (rest.length === 0
      ? ""
      : `<details class="more"><summary>${rest.length} more lines</summary>${pre(rest)}</details>`)
  );
};

const stdoutShown = (block: TranscriptBlock): ReadonlyArray<string> => {
  const parsed = (() => {
    try {
      return JSON.parse(block.stdout.join("\n")) as unknown;
    } catch {
      return undefined;
    }
  })();
  const error = fieldOf(parsed, "error");
  const message = fieldOf(error, "message");
  if (typeof message !== "string" || !block.stderr.join(" ").includes(message.slice(0, 60)))
    return block.stdout;
  const code = fieldOf(error, "code");
  return [`{"error": {"code": ${JSON.stringify(code)}, "message": the error on stderr, …}}`];
};

const sameOutput = (left: TranscriptBlock, right: TranscriptBlock) =>
  left.command === right.command &&
  left.stdout.join("\n") === right.stdout.join("\n") &&
  left.stderr.join("\n") === right.stderr.join("\n") &&
  left.end === right.end;

const commandSegment = (
  label: string,
  block: TranscriptBlock,
  command: ReviewCommand | undefined,
) => {
  const ending =
    command === undefined
      ? block.end
      : command.stopped
        ? "still waiting when stopped"
        : `exit ${command.exitCode}`;
  const took =
    command === undefined
      ? ""
      : `, ${command.stopped ? "stopped after" : "returned after"} ${formatDuration(command.durationMs)}`;
  return (
    `<div class="seg"><div class="lab"><b>${escape(label)}</b> · ${escape(ending)}${escape(took)}</div>` +
    `<pre><span class="l route">$ ${breakable(block.command)}</span></pre>` +
    streamBlock("stdout", stdoutShown(block)) +
    streamBlock("stderr", block.stderr) +
    (block.stdout.length === 0 && block.stderr.length === 0
      ? `<div class="stream">no output</div>`
      : "") +
    `</div>`
  );
};

const sectionWords = new Set(["ERROR", "Error", "DESCRIPTION", "USAGE"]);

const spoken = (lines: ReadonlyArray<string>) =>
  lines
    .map((line) => line.trim().replace(/^Error: /u, ""))
    .filter((line) => line !== "" && !sectionWords.has(line));

const kept = <A>(
  left: ReadonlyArray<A>,
  right: ReadonlyArray<A>,
  same: (a: A, b: A) => boolean,
) => {
  const lengths = Array.from({ length: left.length + 1 }, () =>
    Array.from({ length: right.length + 1 }, () => 0),
  );
  for (let row = left.length - 1; row >= 0; row -= 1)
    for (let column = right.length - 1; column >= 0; column -= 1)
      lengths[row]![column] = same(left[row]!, right[column]!)
        ? lengths[row + 1]![column + 1]! + 1
        : Math.max(lengths[row + 1]![column]!, lengths[row]![column + 1]!);
  const inLeft = new Set<number>();
  const inRight = new Set<number>();
  let row = 0;
  let column = 0;
  while (row < left.length && column < right.length) {
    if (same(left[row]!, right[column]!)) {
      inLeft.add(row);
      inRight.add(column);
      row += 1;
      column += 1;
    } else if (lengths[row + 1]![column]! >= lengths[row]![column + 1]!) row += 1;
    else column += 1;
  }
  return { inLeft, inRight };
};

const unpunctuated = (line: string) => line.replace(/,$/u, "");

const notPrinted = "\u0000";

const treeLines = (tree: string | undefined) =>
  (tree ?? "")
    .split("\n")
    .map((line) => line.trim().replace(/^- /u, ""))
    .filter((line) => line !== "");

const tellingLines = (blocks: ReadonlyArray<TranscriptBlock>): ReadonlyArray<string> => {
  const streams = blocks.map((block) => ({
    stderr: spoken(block.stderr),
    stdout: spoken(stdoutShown(block)),
  }));
  const first = (index: number) =>
    streams[index]?.stderr[0] ?? streams[index]?.stdout[0] ?? "no output";
  const [left, right] = streams;
  if (streams.length !== 2 || left === undefined || right === undefined)
    return streams.map((_, index) => first(index));
  for (const stream of ["stderr", "stdout"] as const) {
    const { inLeft, inRight } = kept(
      left[stream],
      right[stream],
      (a, b) => unpunctuated(a) === unpunctuated(b),
    );
    const removed = left[stream].find((_, index) => !inLeft.has(index));
    const added = right[stream].find((_, index) => !inRight.has(index));
    if (removed !== undefined || added !== undefined)
      return [
        removed ?? (left[stream].length === 0 ? first(0) : notPrinted),
        added ?? (right[stream].length === 0 ? first(1) : notPrinted),
      ];
  }
  return [first(0), first(1)];
};

const focused = (lines: ReadonlyArray<string>, whole = false): ReadonlyArray<string> => {
  const absent = `<span class="absent">not printed</span>`;
  const [left, right] = lines;
  if (lines.length !== 2 || left === undefined || right === undefined || left === right)
    return lines.map((line) => (line === notPrinted ? absent : escape(line)));
  if (left === notPrinted || right === notPrinted)
    return lines.map((line) => (line === notPrinted ? absent : escape(line)));
  const words = [left.split(" "), right.split(" ")] as const;
  const { inLeft, inRight } = kept(words[0], words[1], (a, b) => a === b);
  const changed = words[0].length - inLeft.size + (words[1].length - inRight.size);
  if (changed * 2 > words[0].length + words[1].length) return lines.map((line) => escape(line));
  const firstChange = Math.min(
    ...[
      words[0].findIndex((_, index) => !inLeft.has(index)),
      words[1].findIndex((_, index) => !inRight.has(index)),
    ].filter((index) => index !== -1),
  );
  const lead = !whole && firstChange > 6 ? firstChange - 3 : 0;
  return [inLeft, inRight].map((keptWords, side) => {
    const shown = words[side]!.slice(lead);
    const parts: Array<string> = lead > 0 ? ["…"] : [];
    let open: Array<string> = [];
    const close = () => {
      if (open.length > 0) parts.push(`<mark>${open.join(" ")}</mark>`);
      open = [];
    };
    shown.forEach((word, index) => {
      if (keptWords.has(index + lead)) {
        close();
        parts.push(escape(word));
      } else open.push(escape(word));
    });
    close();
    return parts.join(" ");
  });
};

const outcomeOf = (command: ReviewCommand) =>
  command.stopped ? "still waiting" : `exit ${command.exitCode}`;

interface ComparedRow {
  readonly who: string;
  readonly out: string;
  readonly says: string;
}

const compared = (rows: ReadonlyArray<ComparedRow>, same = false) => {
  if (rows.length === 0) return "";
  const moved = new Set(rows.map((entry) => entry.out)).size > 1;
  return (
    `<div class="cmp${same ? " same" : ""}">` +
    rows
      .map(
        (entry) =>
          `<div class="side"><span class="who">${escape(entry.who)}</span>` +
          `<span class="out${moved ? " moved" : ""}">${escape(entry.out)}</span>` +
          `<span class="says">${entry.says}</span></div>`,
      )
      .join("") +
    `</div>`
  );
};

const comparison = (
  shown: ReadonlyArray<{ label: string; block: TranscriptBlock; command: ReviewCommand }>,
) => {
  const [first, second] = shown;
  if (first === undefined) return "";
  const same = second !== undefined && shown.length === 2 && sameOutput(first.block, second.block);
  const rows = same ? [{ ...second, label: "Both" }] : shown;
  const says = focused(tellingLines(rows.map((entry) => entry.block)));
  return compared(
    rows.map((entry, index) => ({
      who: entry.label,
      out: outcomeOf(entry.command),
      says: says[index] ?? "",
    })),
    same,
  );
};

const treeChange = (before: string | undefined, after: string | undefined) => {
  const was = treeLines(before);
  const now = treeLines(after);
  const { inLeft, inRight } = kept(was, now, (a, b) => a === b);
  return {
    was: was.filter((_, index) => !inLeft.has(index)),
    now: now.filter((_, index) => !inRight.has(index)),
  };
};

const named = (line: string) => line.replace(/:$/u, "");

const pathOf = (value: unknown, field: string): unknown =>
  field.split(".").reduce<unknown>((current, key) => fieldOf(current, key), value);

const stoppedAt = (evidence: JourneyEvidence | undefined) => {
  const first = (evidence?.result?.detail ?? "").split("\n")[0] ?? "";
  const step = /step "([^"]+)" failed/u.exec(first)?.[1];
  if (step !== undefined) return `could not ${step}`;
  const missing = /to contain '(.+)'$/u.exec(first)?.[1];
  return missing === undefined ? first : `the page did not show ${missing}`;
};

const shownOnPage = 2;

const aside = (durations: ReadonlyArray<number>) =>
  durations.length === 0
    ? ""
    : `<span class="aside">${durations.map(formatDuration).join(" → ")}</span>`;

const relativeEvidence = (run: string, journey: string, file: string) =>
  `evidence/${run}/${journey}/${file}`;

type ProofMark = "holds" | "finding" | "open" | "failed";

const markSign: Record<ProofMark, string> = { holds: "✓", finding: "!", open: "?", failed: "✗" };

const markLabel: Record<ProofMark, string> = {
  holds: "Holds",
  finding: "Found, see Watch out",
  open: "Not fully captured",
  failed: "Does not hold",
};

const tally = (marks: ReadonlyArray<ProofMark>) => {
  const count = (mark: ProofMark) => marks.filter((entry) => entry === mark).length;
  const parts = [
    `${count("holds")} hold`,
    ...(count("finding") > 0 ? [`${count("finding")} to watch`] : []),
    ...(count("open") > 0 ? [`${count("open")} not fully captured`] : []),
    ...(count("failed") > 0 ? [`${count("failed")} do not hold`] : []),
  ];
  return `<p class="tally">${marks.length} claims checked against real runs: ${parts.join(", ")}.</p>`;
};

const proofItem = (
  input: ReviewInput,
  item: ReviewProofItem,
  gaps: Array<string>,
  failures: Array<string>,
  images: Array<{ run: string; journey: string; checkpoint: string }>,
) => {
  const asserted = assertedRun(input);
  const sides =
    item.runs ??
    input.change.runs.filter((run) => run.id === "before" || run.asserted).map((run) => run.id);
  const index = item.command ?? 0;
  const heading = item.claim ?? item.title;
  const caption = heading.replaceAll("`", "");
  const commandless =
    item.command === undefined &&
    (item.tabs !== undefined ||
      item.requests !== undefined ||
      item.transcript === true ||
      item.before === "fails" ||
      (input.journeys[asserted]?.[item.journey]?.commands.length ?? 0) === 0);
  const segments: Array<string> = [];
  const shown: Array<{
    side: string;
    label: string;
    block: TranscriptBlock;
    command: ReviewCommand;
  }> = [];
  const present: Array<{
    side: string;
    run: ReviewRun;
    evidence: JourneyEvidence;
    stopped: boolean;
    excused: boolean;
  }> = [];
  let refuted = false;
  const durations: Array<number> = [];
  let complete = true;
  for (const side of sides) {
    const run = runOf(input, side);
    const evidence = input.journeys[side]?.[item.journey];
    if (run === undefined || evidence?.result === undefined) {
      gaps.push(`${item.title}: the ${side} run of ${item.journey} left no result.`);
      complete = false;
      continue;
    }
    const excused = !run.asserted && item.before === "fails";
    const stopped = evidence.result.status === "failed";
    if (excused && !stopped) {
      gaps.push(
        `${item.title}: the ${run.label.toLowerCase()} run of ${item.journey} passed, so it does not show that the journey tests the change.`,
      );
      complete = false;
    }
    if (stopped && !excused) {
      const first = (evidence.result.detail ?? "").split("\n")[0] ?? "";
      if (run.asserted) {
        failures.push(`${item.title}: ${item.journey} failed. ${first}`);
        refuted = true;
      } else
        gaps.push(
          `${item.title}: the ${run.label.toLowerCase()} run of ${item.journey} failed. ${first}`,
        );
      complete = false;
    }
    present.push({ side, run, evidence, stopped, excused });
    if (commandless) continue;
    const block = parseTranscript(evidence.transcript ?? "")[index];
    const command = evidence.commands[index];
    if (block === undefined || command === undefined) {
      gaps.push(`${item.title}: the ${side} run of ${item.journey} has no command ${index + 1}.`);
      complete = false;
      continue;
    }
    durations.push(command.durationMs);
    shown.push({ side, label: run.label, block, command });
  }
  const was = present.find((entry) => entry.side === "before");
  const now = present.find((entry) => entry.side === asserted);
  const differences: Array<string> = [];
  const pageTexts = new Map<string, Array<string>>();
  const answerTexts = new Map<string, Array<string>>();
  const statuses = new Map<string, Array<number>>();
  const add = <A>(map: Map<string, Array<A>>, side: string, value: A) =>
    map.set(side, [...(map.get(side) ?? []), value]);
  const reached = (entry: (typeof present)[number], checkpoint: string) =>
    entry.evidence.checkpoints.includes(checkpoint);
  const missing = (entry: (typeof present)[number], checkpoint: string) => {
    if (entry.stopped && entry.excused) return;
    gaps.push(`${item.title}: no ${checkpoint} screenshot from the ${entry.side} run.`);
    complete = false;
  };
  const pictured = (entry: (typeof present)[number], checkpoint: string) => {
    images.push({ run: entry.side, journey: item.journey, checkpoint });
    return relativeEvidence(entry.side, item.journey, `${checkpoint}.png`);
  };

  const views = (item.tabs ?? []).map((tab) => {
    for (const entry of present)
      if (reached(entry, tab.checkpoint))
        add(pageTexts, entry.side, entry.evidence.trees[tab.checkpoint] ?? "");
      else missing(entry, tab.checkpoint);
    const left =
      was !== undefined && reached(was, tab.checkpoint)
        ? was.evidence.trees[tab.checkpoint]
        : undefined;
    const right =
      now !== undefined && reached(now, tab.checkpoint)
        ? now.evidence.trees[tab.checkpoint]
        : undefined;
    const change = left !== undefined && right !== undefined ? treeChange(left, right) : undefined;
    return {
      ...tab,
      change,
      opened: { before: left !== undefined, after: right !== undefined },
      same: change !== undefined && change.was.length + change.now.length === 0,
    };
  });
  const changedViews = views.flatMap((view) =>
    view.change !== undefined && !view.same ? [{ ...view, change: view.change }] : [],
  );
  const shared = (pick: "was" | "now") =>
    changedViews.length === 0
      ? []
      : changedViews
          .map((view) => view.change[pick])
          .reduce((common, lines) => common.filter((line) => lines.includes(line)));
  const gone = shared("was");
  const arrived = shared("now");
  for (const view of changedViews) differences.push(`${view.label} reads differently`);
  const viewLinks = (view: (typeof views)[number]) => {
    const marks =
      view.change === undefined
        ? ["", ""]
        : focused(
            [named(view.change.was[0] ?? notPrinted), named(view.change.now[0] ?? notPrinted)],
            true,
          );
    const anchors = [was, now].flatMap((entry, position) => {
      if (entry === undefined) return [];
      const there = reached(entry, view.checkpoint);
      if (!there && !entry.evidence.failureShown) return [];
      const file = there
        ? pictured(entry, view.checkpoint)
        : relativeEvidence(entry.side, item.journey, "failure.png");
      return [
        {
          there,
          asserted: entry.run.asserted,
          attributes:
            `href="${escape(file)}" data-title="${escape(`${view.label} · ${caption}`)}" ` +
            `data-pair="${escape(`${item.journey}/${view.checkpoint}`)}" ` +
            `data-tag="${escape(there ? entry.run.label : `${entry.run.label}: not reached`)}" ` +
            `data-alt="${escape(`${view.label}, ${entry.run.label}`)}" ` +
            `data-note="${escape(there ? (marks[position] ?? "") : escape(stoppedAt(entry.evidence)))}"` +
            (there ? "" : ` data-unpaired="1"`),
        },
      ];
    });
    const visible = anchors.find((anchor) => anchor.asserted && anchor.there) ?? anchors.at(-1);
    return anchors
      .map(
        (anchor) =>
          `<a class="view" ${anchor.attributes}${anchor === visible ? "" : " hidden"}>${escape(view.label)}</a>`,
      )
      .join("");
  };
  const listed = (items: ReadonlyArray<(typeof views)[number]>) =>
    items.map(viewLinks).join(` <span class="dot">·</span> `);
  const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? "" : "s"}`;
  const viewRows = ((): { rows: ReadonlyArray<ComparedRow>; same: boolean } | undefined => {
    if (item.tabs === undefined) return undefined;
    const opened = (entry: (typeof present)[number]) =>
      `${views.filter((view) => reached(entry, view.checkpoint)).length} of ${views.length} views`;
    if (was !== undefined && now !== undefined && views.every((view) => view.same))
      return {
        rows: [
          {
            who: "Both",
            out: count(views.length, "view"),
            says: "every view reads the same",
          },
        ],
        same: true,
      };
    const lead = gone[0];
    return {
      rows: present.map((entry) => ({
        who: entry.run.label,
        out: opened(entry),
        says:
          entry === was
            ? lead === undefined
              ? ""
              : escape(named(lead))
            : entry === now
              ? arrived[0] !== undefined
                ? escape(named(arrived[0]))
                : lead === undefined
                  ? ""
                  : `<span class="absent">not on any view</span>`
              : "",
      })),
      same: false,
    };
  })();
  const firstChanged = changedViews[0];
  const viewLines = ((): ReadonlyArray<string> => {
    if (item.tabs === undefined) return [];
    const others = changedViews.slice(1);
    const unopened = views.filter(
      (view) => view.change === undefined && (view.opened.before || view.opened.after),
    );
    return [
      ...(others.length === 0
        ? []
        : [
            `<p class="views">${count(others.length, "more view")} changed${gone.length > 0 ? " the same way" : ""}: ${listed(others)}</p>`,
          ]),
      ...(unopened.length === 0
        ? []
        : [
            `<p class="views">${count(unopened.length, "view")} could not be opened ${unopened.every((view) => !view.opened.before) ? "before" : "on one side"}: ${listed(unopened)}</p>`,
          ]),
    ];
  })();
  const sameViews = views.filter((view) => view.same);

  const requestRows = (item.requests ?? []).map((request) => {
    const found = present.flatMap((entry) => {
      const exchange = entry.evidence.exchanges.find(
        (candidate) => candidate.from === "browser" && candidate.path.endsWith(request.path),
      );
      if (exchange === undefined) {
        gaps.push(`${item.title}: the ${entry.side} run recorded no request to ${request.path}.`);
        complete = false;
        return [];
      }
      add(answerTexts, entry.side, JSON.stringify(exchange.response ?? null));
      add(statuses, entry.side, exchange.status);
      const fields = request.fields.flatMap((field) => {
        const value = pathOf(exchange.response, field);
        return value === undefined ? [] : [`${field}: ${JSON.stringify(value)}`];
      });
      return [{ entry, exchange, fields }];
    });
    const rows = found.map(({ entry, exchange, fields }) => ({
      who: entry.run.label,
      out: String(exchange.status),
      says: fields.map((field) => escape(field)).join(` <span class="dot">·</span> `),
    }));
    const [first, second] = rows;
    const same =
      rows.length === 2 &&
      first !== undefined &&
      second !== undefined &&
      first.out === second.out &&
      first.says === second.says;
    if (rows.length === 2 && !same) differences.push(`the answer to ${request.path} differs`);
    const route = found.at(-1)?.exchange;
    return {
      html:
        (route === undefined
          ? ""
          : `<div class="ran">${escape(route.method)} ${breakable(route.path)}</div>`) +
        compared(same && second !== undefined ? [{ ...second, who: "Both" }] : rows, same),
    };
  });

  const transcripts = (() => {
    if (item.transcript !== true) return undefined;
    const left = was?.evidence.transcript;
    const right = now?.evidence.transcript;
    if (was === undefined || now === undefined || left === undefined || right === undefined) {
      gaps.push(`${item.title}: a transcript of ${item.journey} is missing.`);
      complete = false;
      return undefined;
    }
    add(answerTexts, was.side, left);
    add(answerTexts, now.side, right);
    const steps = right.split("\n").filter((line) => /^(?:\$ |→ )/u.test(line));
    const spoke = `${count(steps.length, steps[0]?.startsWith("$") === true ? "command" : "request")}`;
    const before = left.split("\n");
    const after = right.split("\n");
    const { inLeft, inRight } = kept(before, after, (a, b) => a === b);
    const removed = before.find((_, position) => !inLeft.has(position));
    const added = after.find((_, position) => !inRight.has(position));
    const same = removed === undefined && added === undefined;
    if (!same) differences.push("the transcripts differ");
    const marked = focused([removed ?? notPrinted, added ?? notPrinted]);
    const links = [was, now]
      .map(
        (entry) =>
          `<a href="${escape(relativeEvidence(entry.side, item.journey, "transcript.txt"))}">${escape(entry.run.label.toLowerCase())}</a>`,
      )
      .join(" and ");
    return {
      html: compared(
        same
          ? [{ who: "Both", out: spoke, says: "the same transcript, line for line" }]
          : [was, now].map((entry, position) => ({
              who: entry.run.label,
              out: spoke,
              says: marked[position] ?? "",
            })),
        same,
      ),
      detail: `<div class="code"><div class="seg"><pre>${steps
        .map((line) => `<span class="l route">${breakable(line)}</span>`)
        .join("")}</pre></div></div><p class="note">Whole transcripts: ${links}.</p>`,
    };
  })();

  const shots = (item.checkpoints ?? []).flatMap((checkpoint) => {
    const evidence = input.journeys[asserted]?.[item.journey];
    if (evidence === undefined || !evidence.checkpoints.includes(checkpoint)) {
      gaps.push(`${item.title}: no ${checkpoint} screenshot from the after run.`);
      complete = false;
      return [];
    }
    if (commandless) add(pageTexts, asserted, evidence.trees[checkpoint] ?? "");
    images.push({ run: asserted, journey: item.journey, checkpoint });
    const file = relativeEvidence(asserted, item.journey, `${checkpoint}.png`);
    return [
      `<a class="shot" href="${escape(file)}" data-title="${escape(item.title.replaceAll("`", ""))}"><img src="${escape(file)}" alt="${escape(`${item.title}, ${checkpoint}`)}" loading="lazy"><span class="tag">${escape(checkpoint)}</span></a>`,
    ];
  });
  const paired = [
    ...(item.pairs ?? []),
    ...(firstChanged === undefined ? [] : [firstChanged.checkpoint]),
  ];
  const pageChanges = new Map<string, { was: ReadonlyArray<string>; now: ReadonlyArray<string> }>();
  for (const checkpoint of paired)
    pageChanges.set(
      checkpoint,
      treeChange(
        input.journeys.before?.[item.journey]?.trees[checkpoint],
        input.journeys[asserted]?.[item.journey]?.trees[checkpoint],
      ),
    );
  const moved = (checkpoint: string) => {
    const change = pageChanges.get(checkpoint);
    return change !== undefined && change.was.length + change.now.length > 0;
  };
  const noteFor = (checkpoint: string, side: string) => {
    const change = pageChanges.get(checkpoint);
    if (change === undefined || !moved(checkpoint)) return "";
    const [before, after] = focused(
      [named(change.was[0] ?? notPrinted), named(change.now[0] ?? notPrinted)],
      true,
    );
    return (side === "before" ? before : after) ?? "";
  };
  const pairs = paired.flatMap((checkpoint) =>
    ["before", asserted].flatMap((side) => {
      const run = runOf(input, side);
      const evidence = input.journeys[side]?.[item.journey];
      const entry = present.find((candidate) => candidate.side === side);
      if (
        run === undefined ||
        evidence === undefined ||
        !evidence.checkpoints.includes(checkpoint)
      ) {
        if (entry?.stopped === true && entry.excused) return [];
        gaps.push(`${item.title}: no ${checkpoint} screenshot from the ${side} run.`);
        complete = false;
        return [];
      }
      if (commandless && item.tabs === undefined)
        add(pageTexts, side, evidence.trees[checkpoint] ?? "");
      images.push({ run: side, journey: item.journey, checkpoint });
      const file = relativeEvidence(side, item.journey, `${checkpoint}.png`);
      return [
        {
          checkpoint,
          html: `<a class="shot" href="${escape(file)}" data-title="${escape(caption)}" data-pair="${escape(`${item.journey}/${checkpoint}`)}" data-note="${escape(noteFor(checkpoint, side))}"><img src="${escape(file)}" alt="${escape(`${item.title}, ${run.label}`)}" loading="lazy"><span class="tag">${escape(run.label)}</span></a>`,
        },
      ];
    }),
  );
  const changedPairs = [...new Set(pairs.map((pair) => pair.checkpoint))]
    .filter(moved)
    .map((checkpoint) => {
      const change = pageChanges.get(checkpoint);
      const sideRows = (who: string, lines: ReadonlyArray<string>) => {
        const worded = lines.filter((line) => /"|: \S/u.test(line));
        const picked = (worded.length > 0 ? worded : lines).slice(0, shownOnPage);
        return [
          ...picked.map((text) => ({ who, text })),
          ...(lines.length > picked.length
            ? [{ who, text: `${notPrinted}${lines.length - picked.length}` }]
            : []),
        ];
      };
      const rows = [
        ...sideRows("Before", change?.was ?? []),
        ...sideRows("After", change?.now ?? []),
      ];
      const marked =
        change !== undefined && change.was.length === 1 && change.now.length === 1
          ? focused([change.was[0] ?? "", change.now[0] ?? ""], true)
          : rows.map((entry) =>
              entry.text.startsWith(notPrinted)
                ? `<span class="absent">and ${count(Number(entry.text.slice(1)), "more line")}</span>`
                : escape(named(entry.text)),
            );
      const where = views.find((view) => view.checkpoint === checkpoint)?.label;
      return (
        `<div class="onpage"><div class="lab">What changed on the page${where === undefined ? "" : `: ${escape(where)}`}</div><div class="cmp page">` +
        rows
          .map(
            (entry, position) =>
              `<div class="side"><span class="who">${rows[position - 1]?.who === entry.who ? "" : entry.who}</span><span class="says">${marked[position] ?? ""}</span></div>`,
          )
          .join("") +
        `</div><div class="shots">${pairs
          .filter((pair) => pair.checkpoint === checkpoint)
          .map((pair) => pair.html)
          .join("")}</div></div>`
      );
    });
  const samePairs = pairs.filter((pair) => !moved(pair.checkpoint)).map((pair) => pair.html);
  if (item.tabs === undefined)
    for (const checkpoint of item.pairs ?? [])
      if (moved(checkpoint)) differences.push(`${checkpoint} reads differently`);
  const bareRows =
    commandless && viewRows === undefined && requestRows.length === 0 && transcripts === undefined
      ? compared(
          present.map((entry) => {
            const first = (item.pairs ?? [])
              .map((checkpoint) => pageChanges.get(checkpoint)?.now[0])
              .find((line) => line !== undefined);
            return {
              who: entry.run.label,
              out: entry.stopped ? "stopped" : "passed",
              says: entry.stopped
                ? escape(stoppedAt(entry.evidence))
                : first === undefined
                  ? count(entry.evidence.checkpoints.length, "screen")
                  : escape(named(first)),
            };
          }),
        )
      : "";

  const texts = (side: string) => {
    const command = shown.find((candidate) => candidate.side === side);
    if (command !== undefined)
      return [[...command.block.stdout, ...command.block.stderr].join("\n")];
    const page = pageTexts.get(side) ?? [];
    return page.length > 0 ? page : (answerTexts.get(side) ?? []);
  };
  const verb = commandless ? "show" : "print";
  const unmet = Object.entries(item.expect ?? {}).flatMap(([side, expected]) => {
    const entry = present.find((candidate) => candidate.side === side);
    if (entry === undefined) return [`there is no ${side} run to check`];
    const command = shown.find((candidate) => candidate.side === side);
    if (!commandless && command === undefined) return [`there is no ${side} run to check`];
    const who = entry.run.label.toLowerCase();
    const outcome =
      command === undefined
        ? undefined
        : command.command.stopped
          ? "waiting"
          : command.command.exitCode;
    const read = texts(side);
    const answered = statuses.get(side) ?? [];
    const says = expected.says;
    const lacks = expected.lacks;
    return [
      ...(expected.exit !== undefined && expected.exit !== outcome
        ? [
            `${who} was expected to end with ${expected.exit} and ended with ${outcome ?? "no command"}`,
          ]
        : []),
      ...(expected.status !== undefined &&
      (answered.length === 0 || answered.some((status) => status !== expected.status))
        ? [
            `${who} was expected to answer ${expected.status} and answered ${answered.length === 0 ? "nothing" : answered.join(", ")}`,
          ]
        : []),
      ...(says !== undefined && (read.length === 0 || read.some((text) => !text.includes(says)))
        ? [`${who} did not ${verb} "${says}"`]
        : []),
      ...(lacks !== undefined && read.some((text) => text.includes(lacks))
        ? [`${who} still ${verb}ed "${lacks}"`]
        : []),
    ];
  });
  if (item.unchanged === true && differences.length > 0)
    unmet.push(`it was expected to be the same before and after, but ${differences.join(", ")}`);
  if (unmet.length > 0) failures.push(`${heading}: ${unmet.join("; ")}.`);
  const [first, second] = shown;
  if (
    shown.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    sameOutput(first.block, second.block)
  )
    segments.push(
      commandSegment(
        `${first.label} and ${second.label.toLowerCase()}, the same`,
        second.block,
        second.command,
      ),
    );
  else
    for (const entry of shown)
      segments.push(commandSegment(entry.label, entry.block, entry.command));
  const answer = (() => {
    if (item.answer === undefined) return "";
    const exchange = answerFor(input.journeys[asserted]?.[item.journey], item.answer.path);
    if (exchange === undefined) {
      gaps.push(`${item.title}: the host's answer to ${item.answer.path} was not recorded.`);
      complete = false;
      return "";
    }
    const rows = item.answer.fields.flatMap((field) => {
      const value = fieldOf(exchange.response, field);
      return value === undefined ? [] : [`"${field}": ${JSON.stringify(value)}`];
    });
    return (
      `<div class="code"><div class="seg"><div class="lab">Host's answer to the CLI · ${escape(exchange.method)} ${breakable(exchange.path)} · ${exchange.status}</div>` +
      `<pre>${rows.map((row) => `<span class="l">${breakable(row)}</span>`).join("")}</pre></div></div>`
    );
  })();
  const note = item.note === undefined ? undefined : resolveText(input, item.note, gaps);
  const context = [...samePairs, ...shots];
  const mark: ProofMark =
    refuted || unmet.length > 0
      ? "failed"
      : !complete
        ? "open"
        : item.finding === true
          ? "finding"
          : "holds";
  const ran = commandless ? undefined : shown.at(-1)?.block.command;
  const folded = [
    ...(segments.length === 0
      ? []
      : [
          `<div class="code sides${segments.length === 2 ? " two" : ""}">${segments.join("")}</div>`,
        ]),
    ...(answer === "" ? [] : [answer]),
    ...(sameViews.length === 0
      ? []
      : [
          `<p class="views">${sameViews.length === views.length ? "Every view reads" : `${count(sameViews.length, "view")} read${sameViews.length === 1 ? "s" : ""}`} the same before and after: ${listed(sameViews)}</p>`,
        ]),
    ...(transcripts === undefined ? [] : [transcripts.detail]),
    ...(context.length === 0
      ? []
      : [
          `<p class="note">${samePairs.length > 0 ? "These screens read the same before and after." : "Screens from the after run."}</p><div class="shots">${context.join("")}</div>`,
        ]),
  ];
  return {
    mark,
    html:
      `<div class="item ${mark}"><h3><span class="mark" aria-label="${markLabel[mark]}">${markSign[mark]}</span><span>${withCode(heading)}</span>${aside(durations)}</h3><div class="body">` +
      (ran === undefined ? "" : `<div class="ran">$ ${breakable(ran)}</div>`) +
      comparison(shown) +
      (viewRows === undefined ? "" : compared(viewRows.rows, viewRows.same)) +
      requestRows.map((request) => request.html).join("") +
      (transcripts === undefined ? "" : transcripts.html) +
      bareRows +
      (note === undefined ? "" : `<p class="note">${withCode(note)}</p>`) +
      changedPairs.join("") +
      viewLines.join("") +
      (folded.length === 0 || (segments.length === 0 && folded.length === 1 && answer !== "")
        ? answer
        : `<details class="full"><summary>Details</summary>${folded.join("")}</details>`) +
      `</div></div>`,
  };
};

const commonParent = (commands: ReadonlyArray<string>) => {
  const split = commands.map((command) => command.split(" "));
  const first = split[0] ?? [];
  const shared = first.filter((word, index) => split.every((words) => words[index] === word));
  return first.slice(0, shared.length).join(" ");
};

interface CliFact {
  readonly sign: "+" | "-";
  readonly command: string;
  readonly rest: string;
}

export const contractSentences = (diff: string): ReadonlyArray<string> => {
  const facts: Array<CliFact> = [];
  const other: Array<string> = [];
  let file = "";
  for (const line of diff.split("\n")) {
    const header = /^\+\+\+ \S*?surface\/(\S+?)(?:\t|$)/u.exec(line);
    if (header !== null) {
      file = header[1] ?? "";
      continue;
    }
    if (line.startsWith("---") || line.startsWith("+++") || !/^[+-]/u.test(line)) continue;
    const sign = line[0] === "+" ? "+" : "-";
    const body = line.slice(1);
    if (body.startsWith("#")) continue;
    const split = body.indexOf("  ");
    if (file.startsWith("cli/") && split > 0)
      facts.push({ sign, command: body.slice(0, split), rest: body.slice(split + 2) });
    else other.push(`${sign === "+" ? "Adds" : "Removes"} ${inline(body)} in ${inline(file)}`);
  }
  const removed = new Set(
    facts
      .filter((fact) => fact.rest === "command" && fact.sign === "-")
      .map((fact) => fact.command),
  );
  const added = new Set(
    facts
      .filter((fact) => fact.rest === "command" && fact.sign === "+")
      .map((fact) => fact.command),
  );
  const sentences: Array<string> = [];
  for (const command of removed) sentences.push(`Command ${inline(command)} is removed`);
  for (const command of added) sentences.push(`Command ${inline(command)} is added`);
  const rest = facts.filter((fact) => !removed.has(fact.command) && !added.has(fact.command));
  const flags = new Map<string, { plus: Array<string>; minus: Array<string> }>();
  for (const fact of rest) {
    const flag = /^flag (--[\w-]+)(.*)$/u.exec(fact.rest);
    const key =
      flag === null
        ? `${fact.command}\u0000${fact.rest.split(":")[0]}`
        : `${fact.command}\u0000${flag[1]}`;
    const entry = flags.get(key) ?? { plus: [], minus: [] };
    (fact.sign === "+" ? entry.plus : entry.minus).push(fact.rest);
    flags.set(key, entry);
  }
  for (const [key, entry] of flags) {
    const [command, subject] = key.split("\u0000") as [string, string];
    const description = (rows: ReadonlyArray<string>) =>
      rows.map((row) => /description: (.*)$/u.exec(row)?.[1]).find((text) => text !== undefined);
    if (subject.startsWith("--")) {
      const flagAdded =
        entry.plus.some((row) => /^flag --[\w-]+:/u.test(row)) &&
        !entry.minus.some((row) => /^flag --[\w-]+:/u.test(row));
      const flagRemoved =
        entry.minus.some((row) => /^flag --[\w-]+:/u.test(row)) &&
        !entry.plus.some((row) => /^flag --[\w-]+:/u.test(row));
      if (flagAdded) sentences.push(`${inline(command)} accepts ${inline(subject)}`);
      else if (flagRemoved)
        sentences.push(`${inline(command)} no longer accepts ${inline(subject)}`);
      else {
        const now = description(entry.plus);
        if (now !== undefined)
          sentences.push(
            `${inline(subject)} on ${inline(command)} is now described as “${escape(now)}”`,
          );
        else
          sentences.push(
            `${inline(subject)} on ${inline(command)} changes: ${entry.plus.map(inline).join(", ")}`,
          );
      }
      continue;
    }
    if (subject.startsWith("example")) {
      for (const row of entry.minus)
        sentences.push(
          `${inline(command)} no longer shows the example ${inline(row.replace(/^example \d+: /u, ""))}`,
        );
      for (const row of entry.plus)
        sentences.push(
          `${inline(command)} shows the example ${inline(row.replace(/^example \d+: /u, ""))}`,
        );
      continue;
    }
    const now = description(entry.plus);
    if (subject === "description" && now !== undefined)
      sentences.push(`${inline(command)} is now described as “${escape(now)}”`);
    else
      for (const row of [
        ...entry.minus.map((row) => `no longer has ${inline(row)}`),
        ...entry.plus.map((row) => `has ${inline(row)}`),
      ])
        sentences.push(`${inline(command)} ${row}`);
  }
  const grouped = new Map<string, Array<string>>();
  for (const sentence of sentences) {
    const match = /^<code>([^<]+)<\/code> on <code>([^<]+)<\/code> (.*)$/u.exec(sentence);
    const key = match === null ? sentence : `${match[1]}\u0000${match[3]}`;
    const commands = grouped.get(key) ?? [];
    if (match !== null) commands.push(match[2] ?? "");
    grouped.set(key, commands);
  }
  return [
    ...[...grouped].map(([key, commands]) => {
      if (commands.length === 0) return key;
      const [flag, rest] = key.split("\u0000") as [string, string];
      const where =
        commands.length === 1
          ? `<code>${commands[0]}</code>`
          : `${commands.length} <code>${commonParent(commands)}</code> commands`;
      return `<code>${flag}</code> on ${where} ${rest}`;
    }),
    ...other,
  ];
};

const patchSize = (patch: string) => {
  const lines = patch.split("\n");
  const files = lines.filter((line) => line.startsWith("diff --git")).length;
  const added = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const removed = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  return { files, added, removed };
};

const paragraphs = (rows: ReadonlyArray<string>) =>
  rows.map((row) => `<p>${withCode(row)}</p>`).join("");

const row = (label: string, body: string, kind = "") =>
  `<section class="row${kind === "" ? "" : ` ${kind}`}"><h2>${label}</h2><div>${body}</div></section>`;

const verdictLabel: Record<ReviewVerdict, string> = {
  passed: "Passed",
  inconclusive: "Inconclusive",
  failed: "Failed",
};

export const renderReview = (input: ReviewInput): RenderedReview => {
  const gaps: Array<string> = [];
  const failures: Array<string> = [];
  const images: Array<{ run: string; journey: string; checkpoint: string }> = [];
  const proof = input.description.proof.map((item) =>
    proofItem(input, item, gaps, failures, images),
  );
  const quiet = (input.description.quiet ?? []).flatMap((text) => {
    const resolved = resolveText(input, text, gaps);
    return resolved === undefined ? [] : [`<p class="quiet">${withCode(resolved)}</p>`];
  });
  const watch = (input.description.watch ?? []).flatMap((text) => {
    const resolved = resolveText(input, text, gaps);
    return resolved === undefined ? [] : [resolved];
  });
  if (!input.change.surfaceRan)
    gaps.push("The contract snapshots were not regenerated for both builds.");
  const changed = input.change.surfaceRan ? contractSentences(input.surfaceDiff) : [];
  for (const gap of input.description.notCaptured ?? []) gaps.push(gap);
  for (const gap of input.change.gaps) gaps.push(gap);
  const verdict: ReviewVerdict =
    failures.length > 0 ? "failed" : gaps.length > 0 ? "inconclusive" : "passed";
  const size = patchSize(input.patch);
  const meta = [
    input.change.label,
    `+${size.added} −${size.removed}`,
    `${size.files} file${size.files === 1 ? "" : "s"}`,
    `base ${input.change.base.slice(0, 10)}`,
    `fetched ${input.change.fetchedAt}`,
  ];
  const sections = [
    row("Problem", paragraphs(input.description.problem)),
    row("Fix", paragraphs(input.description.fix)),
    row(
      "Proof",
      tally(proof.map((entry) => entry.mark)) +
        proof.map((entry) => entry.html).join("") +
        quiet.join("") +
        input.change.adaptations.map((text) => `<p class="quiet">${withCode(text)}</p>`).join(""),
    ),
  ];
  if (failures.length > 0) sections.push(row("Failed", paragraphs(failures), "fail"));
  if (gaps.length > 0) sections.push(row("Not captured", paragraphs(gaps), "warn"));
  if (watch.length > 0) sections.push(row("Watch out", paragraphs(watch), "warn"));
  if (changed.length > 0)
    sections.push(
      row(
        "Changed",
        `<ul class="facts">${changed.map((sentence) => `<li>${sentence}</li>`).join("")}</ul>`,
      ),
    );
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(input.description.title)}</title><style>${css}</style></head>
<body>
<div class="meta"><span class="status ${verdict}"><i></i>${verdictLabel[verdict]}</span>${meta.map((part) => `<span>${escape(part)}</span>`).join("")}</div>
<h1>${escape(input.description.title)}</h1>
${sections.join("\n")}
<footer><a href="evidence/">Evidence files</a><a href="change.patch">The change</a></footer>
<dialog id="viewer"><div class="bar"><span class="cap"></span><span class="sides-of"></span><span class="count"></span><button class="close" type="button" aria-label="Close">Close</button></div><div class="look"></div><button class="prev" type="button" aria-label="Previous image"></button><div class="stage"><div class="frame"><img alt=""><div class="boxes"></div></div></div><button class="next" type="button" aria-label="Next image"></button></dialog>
<script>${viewerScript}</script>
</body></html>
`;
  return { html, verdict, gaps, failures, checkpointImages: images };
};

export const renderEvidenceIndex = (title: string, files: ReadonlyArray<string>) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evidence · ${escape(title)}</title><style>${css}</style></head>
<body><h1>Evidence</h1><p class="note">Every file the page was rendered from. Device codes and tokens are redacted.</p>
<ul class="files">${files.map((file) => `<li><a href="${escape(file)}">${escape(file)}</a></li>`).join("")}</ul>
<footer><a href="../">Back to the review</a></footer></body></html>
`;

const stampHeight = 34;

const viewerScript = `
const shots = [...document.querySelectorAll("a.shot, a.view")];
const tagOf = (shot) => shot.dataset.tag || shot.querySelector(".tag").textContent;
const altOf = (shot) => shot.dataset.alt || shot.querySelector("img").alt;
const viewer = document.getElementById("viewer");
const image = viewer.querySelector("img");
const boxes = viewer.querySelector(".boxes");
const caption = viewer.querySelector(".cap");
const look = viewer.querySelector(".look");
const sides = viewer.querySelector(".sides-of");
const count = viewer.querySelector(".count");
const found = new Map();
let at = 0;
const loaded = (source) => new Promise((resolve) => { const picture = new Image(); picture.onload = () => resolve(picture); picture.src = source; });
const pixels = (picture, width, height) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(picture, 0, 0);
  return context.getImageData(0, 0, width, height).data;
};
const regions = async (first, second) => {
  const [left, right] = await Promise.all([loaded(first), loaded(second)]);
  const width = Math.min(left.naturalWidth, right.naturalWidth);
  const height = Math.min(left.naturalHeight, right.naturalHeight) - ${stampHeight};
  const cell = 16;
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const before = pixels(left, width, height);
  const after = pixels(right, width, height);
  const hot = new Uint8Array(columns * rows);
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const index = (y * width + x) * 4;
      if (Math.abs(before[index] - after[index]) + Math.abs(before[index + 1] - after[index + 1]) + Math.abs(before[index + 2] - after[index + 2]) > 48)
        hot[Math.floor(y / cell) * columns + Math.floor(x / cell)] = 1;
    }
  const seen = new Uint8Array(hot.length);
  const result = [];
  for (let start = 0; start < hot.length; start += 1) {
    if (!hot[start] || seen[start]) continue;
    let x0 = columns, y0 = rows, x1 = 0, y1 = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length > 0) {
      const next = stack.pop();
      const x = next % columns;
      const y = Math.floor(next / columns);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (let dy = -2; dy <= 2; dy += 1)
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue;
          const near = ny * columns + nx;
          if (hot[near] && !seen[near]) { seen[near] = 1; stack.push(near); }
        }
    }
    const full = height + ${stampHeight};
    result.push([(x0 * cell - 6) / width, (y0 * cell - 6) / full, ((x1 - x0 + 1) * cell + 12) / width, ((y1 - y0 + 1) * cell + 12) / full]);
  }
  return result;
};
const outline = async (shot) => {
  boxes.replaceChildren();
  const mates = shots.filter((other) => other.dataset.pair && other.dataset.pair === shot.dataset.pair);
  if (mates.length !== 2 || mates.some((mate) => mate.dataset.unpaired)) return;
  if (!found.has(shot.dataset.pair)) found.set(shot.dataset.pair, regions(mates[0].href, mates[1].href));
  const list = await found.get(shot.dataset.pair);
  if (shots[at] !== shot) return;
  for (const [left, top, width, height] of list) {
    const box = document.createElement("span");
    box.style.cssText = "left:" + left * 100 + "%;top:" + top * 100 + "%;width:" + width * 100 + "%;height:" + height * 100 + "%";
    boxes.append(box);
  }
};
const show = (index) => {
  at = (index + shots.length) % shots.length;
  const shot = shots[at];
  image.src = shot.href;
  image.alt = altOf(shot);
  caption.textContent = shot.dataset.title;
  look.innerHTML = shot.dataset.note ? "<b>" + tagOf(shot) + "</b> " + shot.dataset.note : "";
  count.textContent = (at + 1) + " of " + shots.length;
  sides.replaceChildren();
  const mates = shot.dataset.pair ? shots.filter((other) => other.dataset.pair === shot.dataset.pair) : [shot];
  for (const mate of mates) {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.textContent = tagOf(mate);
    if (mate === shot) pill.className = "on";
    pill.addEventListener("click", () => show(shots.indexOf(mate)));
    sides.append(pill);
  }
  outline(shot);
  for (const near of [at - 1, at + 1]) new Image().src = shots[(near + shots.length) % shots.length].href;
};
shots.forEach((shot, index) => shot.addEventListener("click", (event) => { event.preventDefault(); show(index); viewer.showModal(); }));
viewer.querySelector(".prev").addEventListener("click", () => show(at - 1));
viewer.querySelector(".next").addEventListener("click", () => show(at + 1));
viewer.querySelector(".close").addEventListener("click", () => viewer.close());
viewer.addEventListener("click", (event) => { if (event.target === viewer) viewer.close(); });
viewer.addEventListener("keydown", (event) => { if (event.key === "ArrowLeft") show(at - 1); if (event.key === "ArrowRight") show(at + 1); });
let touchedAt = null;
viewer.addEventListener("touchstart", (event) => { touchedAt = event.touches[0].clientX; }, { passive: true });
viewer.addEventListener("touchend", (event) => {
  if (touchedAt === null) return;
  const moved = event.changedTouches[0].clientX - touchedAt;
  touchedAt = null;
  if (Math.abs(moved) > 40) show(at + (moved < 0 ? 1 : -1));
});
`;

const css = `
:root { color-scheme: light dark;
  --bg:#ffffff; --fg:#131316; --muted:#6a6a76; --faint:#9494a0; --line:#ececf0; --soft:#f6f6f8;
  --green:#12855a; --red:#c0362c; --amber:#8a5a00; --warn-bg:#fcf5e1; --fail-bg:#fdebe9; --mark:#fbe9a8;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
@media (prefers-color-scheme: dark) { :root {
  --bg:#0b0b0d; --fg:#ececf0; --muted:#9c9ca8; --faint:#6f6f7a; --line:#202025; --soft:#141418;
  --green:#3ecf8e; --red:#f47067; --amber:#dba63c; --warn-bg:rgba(219,166,60,.10); --fail-bg:rgba(244,112,103,.15); --mark:rgba(219,166,60,.32); } }
* { box-sizing: border-box; }
html { background: var(--bg); -webkit-text-size-adjust: 100%; }
body { margin: 0 auto; max-width: 780px; padding: 18px 20px 56px; color: var(--fg);
  font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
a { color: inherit; }
.meta { display: flex; flex-wrap: wrap; align-items: center; row-gap: 2px; margin-top: 20px; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
.meta .status { display: inline-flex; align-items: center; gap: 7px; color: var(--fg); font-weight: 600; }
.meta .status i { width: 8px; height: 8px; border-radius: 50%; background: var(--green); }
.meta .status.inconclusive i { background: var(--amber); }
.meta .status.failed i { background: var(--red); }
.meta span + span::before { content: "·"; margin: 0 7px; color: var(--faint); }
h1 { margin: 6px 0 24px; font-size: 21px; line-height: 1.25; font-weight: 650; letter-spacing: -0.015em; text-wrap: balance; }
.row { display: grid; grid-template-columns: 92px minmax(0, 1fr); column-gap: 18px; padding: 17px 0; border-top: 1px solid var(--line); }
.row > h2 { margin: 0; font-size: 12.5px; line-height: 21.7px; font-weight: 600; color: var(--muted); }
.row p { margin: 0 0 8px; max-width: 64ch; text-wrap: pretty; }
.row p:last-child { margin-bottom: 0; }
.tally { margin: 0 0 14px !important; font-size: 13px; color: var(--muted); }
.item + .item { margin-top: 14px; padding-top: 13px; border-top: 1px solid var(--line); }
.item h3 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 4px; font-size: 14px; font-weight: 600; }
.item h3 > span:nth-child(2) { flex: 1 1 auto; min-width: 0; }
.item h3 .mark { flex: none; width: 16px; font-weight: 700; text-align: center; color: var(--green); }
.item.finding h3 .mark, .item.open h3 .mark { color: var(--amber); }
.item.failed h3 .mark { color: var(--red); }
.item .body { margin-left: 24px; }
.item .ran { margin-bottom: 3px; font: 12px/1.6 var(--mono); color: var(--faint); font-variant-ligatures: none; overflow-wrap: anywhere; }
.cmp { display: grid; grid-template-columns: max-content max-content minmax(0, 1fr); column-gap: 12px; row-gap: 3px; align-items: baseline; }
.cmp .side { display: contents; }
.cmp .who { font-size: 12px; font-weight: 600; color: var(--muted); }
.cmp .side:last-child .who { color: var(--fg); }
.cmp.same .who, .cmp.same .says { color: var(--muted); }
.cmp .out { font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.cmp .out.moved { color: var(--fg); font-weight: 600; }
.cmp .says { min-width: 0; font: 12.5px/1.6 var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-ligatures: none; }
.cmp mark { padding: 0 2px; border-radius: 3px; background: var(--mark); color: inherit; }
.cmp .absent { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--faint); }
.cmp .dot, .views .dot { margin: 0 3px; color: var(--faint); }
.cmp + .ran { margin-top: 8px; }
.views { margin: 8px 0 0 !important; max-width: none !important; font-size: 13px; color: var(--muted); }
a.view { color: var(--fg); cursor: zoom-in; text-decoration: underline; text-decoration-color: var(--line); text-underline-offset: 3px; }
a.view[hidden] { display: none; }
.onpage { margin-top: 8px; }
.onpage > .lab { margin-bottom: 3px; font-size: 12px; font-weight: 600; color: var(--muted); }
.cmp.page { grid-template-columns: max-content minmax(0, 1fr); margin-bottom: 8px; }
.cmp.page .says { white-space: normal; overflow: visible; }
details.full { margin-top: 6px; }
details.full > summary { display: inline-block; cursor: pointer; font-size: 12.5px; color: var(--muted); list-style: none; text-decoration: underline; text-decoration-color: var(--line); text-underline-offset: 3px; }
details.full > summary::-webkit-details-marker { display: none; }
details.full[open] > summary { margin-bottom: 8px; }
details.full > .code + .code { margin-top: 8px; }
.sides.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.sides.two .seg + .seg { border-top: 0; border-left: 1px solid var(--line); }
.seg .lab b { color: var(--fg); }
.item h3 .aside { font-weight: 400; font-size: 13px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.item > * + * { margin-top: 8px; }
.note { margin: 8px 0 0 !important; font-size: 13px; color: var(--muted); }
.quiet { margin-top: 22px !important; font-size: 13px; color: var(--muted); }
.code { background: var(--soft); border-radius: 10px; overflow: hidden; }
.seg { padding: 9px 12px 10px; }
.seg + .seg { border-top: 1px solid var(--line); }
.seg .lab { margin-bottom: 3px; font-size: 11.5px; font-weight: 600; color: var(--faint); }
.stream { margin-top: 5px; font-size: 11px; color: var(--faint); }
pre { margin: 0; font: 12.5px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; font-variant-ligatures: none; }
pre .l { display: block; padding-left: 2ch; text-indent: -2ch; }
pre .l.route { font-weight: 600; }
details.more > summary { cursor: pointer; font-size: 12px; color: var(--muted); list-style: none; }
details.more > summary::-webkit-details-marker { display: none; }
details.more > summary::after { content: " · Show"; text-decoration: underline; text-underline-offset: 3px; }
details.more[open] > summary::after { content: " · Hide"; }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 168px)); gap: 8px; }
.shot { position: relative; display: block; border-radius: 10px; overflow: hidden; background: var(--soft); border: 1px solid var(--line); }
.shot { cursor: zoom-in; }
.shot img { display: block; width: 100%; height: auto; }
#viewer { width: 100vw; max-width: 100vw; height: 100dvh; max-height: 100dvh; margin: 0; padding: 0; border: 0; background: rgba(8, 8, 10, .94); color: #ececf0; }
#viewer::backdrop { background: rgba(8, 8, 10, .94); }
#viewer[open] { display: grid; grid-template-rows: auto auto minmax(0, 1fr); grid-template-columns: 56px minmax(0, 1fr) 56px; }
#viewer .look { grid-column: 1 / -1; padding: 0 14px 10px; font: 12.5px/1.5 var(--mono); color: #c9c9d2; overflow-wrap: anywhere; }
#viewer .look:empty { display: none; }
#viewer .look b { margin-right: 8px; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: #ececf0; }
#viewer .look mark { padding: 0 2px; border-radius: 3px; background: rgba(219, 166, 60, .38); color: inherit; }
#viewer .stage { grid-column: 2; grid-row: 3; display: flex; align-items: center; justify-content: center; min-width: 0; min-height: 0; }
#viewer .prev, #viewer .next { grid-row: 3; }
#viewer .frame { position: relative; display: inline-block; max-width: 100%; max-height: 100%; line-height: 0; }
#viewer .boxes span { position: absolute; border: 2px solid #f0b429; border-radius: 6px; box-shadow: 0 0 0 9999px rgba(8, 8, 10, .35); pointer-events: none; }
#viewer .boxes span + span { box-shadow: none; }
#viewer .bar { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; padding: 10px 14px; font-size: 13px; }
#viewer .cap { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
#viewer .sides-of { display: inline-flex; gap: 4px; margin-left: auto; }
#viewer .sides-of button { padding: 4px 11px; border: 1px solid #3a3a42; border-radius: 999px; background: none; color: #a8a8b4; font: inherit; font-size: 12.5px; cursor: pointer; }
#viewer .sides-of button.on { border-color: #ececf0; background: #ececf0; color: #0b0b0d; font-weight: 600; }
#viewer .count { color: #8e8e99; font-variant-numeric: tabular-nums; white-space: nowrap; }
#viewer .close { padding: 4px 10px; border: 0; border-radius: 8px; background: #26262c; color: inherit; font: inherit; font-size: 12.5px; cursor: pointer; }
#viewer img { display: block; max-width: 100%; max-height: calc(100dvh - 120px); border-radius: 6px; }
#viewer .prev, #viewer .next { border: 0; background: none; color: #ececf0; cursor: pointer; }
#viewer .prev::before { content: "‹"; font-size: 34px; }
#viewer .next::before { content: "›"; font-size: 34px; }
.shot .tag { position: absolute; top: 6px; left: 8px; padding: 1px 6px; border-radius: 6px; background: var(--bg); font-size: 11.5px; font-weight: 600; color: var(--muted); }
.warn > h2 { color: var(--amber); }
.warn > div, .fail > div { margin: -3px 0; padding: 10px 12px; border-radius: 10px; background: var(--warn-bg); }
.fail > h2 { color: var(--red); }
.fail > div { background: var(--fail-bg); }
.warn > div p, .fail > div p { max-width: none; }
code { padding: 1px 4px; border-radius: 4px; background: var(--soft); font: 12px/1.4 var(--mono); font-variant-ligatures: none; overflow-wrap: anywhere; }
.facts { margin: 0; padding: 0; list-style: none; }
.facts li { margin: 4px 0 0; }
.files { padding-left: 18px; font: 12.5px/1.8 var(--mono); }
footer { display: flex; justify-content: space-between; align-items: center; padding-top: 16px; border-top: 1px solid var(--line); font-size: 13px; }
footer a { color: var(--muted); text-decoration: none; }
@media (max-width: 560px) {
  body { padding: 14px 16px 48px; }
  h1 { font-size: 20px; margin-bottom: 20px; }
  .row { grid-template-columns: 1fr; row-gap: 5px; padding: 15px 0; }
  .row > h2 { line-height: 1.5; }
  .item .body { margin-left: 0; }
  .cmp { grid-template-columns: max-content minmax(0, 1fr); }
  .cmp .says { grid-column: 1 / -1; margin-bottom: 4px; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .cmp.page .says { grid-column: auto; margin-bottom: 0; display: block; }
  .sides.two { grid-template-columns: 1fr; }
  .sides.two .seg + .seg { border-left: 0; border-top: 1px solid var(--line); }
  #viewer[open] { grid-template-columns: 34px minmax(0, 1fr) 34px; }
  .warn > div, .fail > div { margin: 2px 0 0; }
}
`;
