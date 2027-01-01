import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { afterAll, afterEach, beforeEach, expect, inject, type SnapshotSerializer } from "vitest";
import { tripwireDirectory } from "../contracts/run.ts";
import { repositoryRoot } from "../implementation/call-site.ts";
import { installEgressGuard } from "../implementation/egress.ts";
import { installHandleTracker } from "../implementation/handles.ts";
import { makeNormaliser } from "../implementation/normalise.ts";
import { currentSession, installSession } from "../implementation/session.ts";
import { installTripwires, tripwireModes } from "../implementation/tripwires.ts";

const session =
  currentSession() ??
  installSession({
    seed: inject("labSeed"),
    t0: inject("labT0"),
    templateDirectory: inject("labTemplate"),
    emptyCluster: inject("labEmptyCluster"),
    egress: installEgressGuard(),
    tripwires: installTripwires(),
    misuse: [],
  });
const handles = installHandleTracker();

const normalisedSnapshots: Extract<SnapshotSerializer, { serialize: unknown }> = {
  test: (value) => value !== null && value !== undefined,
  serialize: (value, config, indentation, depth, refs, printer) =>
    printer(
      makeNormaliser({ t0: session.t0 }).value(value),
      { ...config, plugins: config.plugins.filter((plugin) => plugin !== normalisedSnapshots) },
      indentation,
      depth,
      refs,
    ),
};
expect.addSnapshotSerializer(normalisedSnapshots);

beforeEach(() => {
  session.egress.take();
  session.misuse.splice(0);
  handles.start();
});

afterEach(async () => {
  await handles.settle();
  const violations = session.egress.take();
  const misuse = session.misuse.splice(0);
  const problems = [
    ...violations.map(
      (violation) =>
        `Egress denied: ${violation.via} ${violation.target} from ${violation.site}. Tests reach only loopback and registered stand-ins.`,
    ),
    ...misuse,
  ];
  if (problems.length > 0) throw new Error(problems.join("\n"));
});

afterAll(async () => {
  await handles.settle();
  const file = expect.getState().testPath;
  const report = session.tripwires.report();
  if (file === undefined || report.length === 0) return;
  const directory = resolve(repositoryRoot, tripwireDirectory);
  await mkdir(directory, { recursive: true });
  const name = relative(repositoryRoot, file).replaceAll("/", "__");
  await writeFile(
    join(directory, `${name}.json`),
    JSON.stringify(
      report.map((entry) => ({
        ...entry,
        mode: tripwireModes[entry.tripwire],
        file: relative(repositoryRoot, file),
      })),
    ),
  );
});
