import { Effect, FileSystem, Path } from "effect";
import type { Journey, JourneyProblem } from "../contracts/journey.ts";

export const defaultAppMarks: ReadonlyArray<readonly [RegExp, string]> = [
  [/link "Open Executor":\n\s*- \/url: [^\n]*\/apps\//u, "the default app's card on the Apps page"],
  [/Your Executor access|Executor API key/u, "the default app's account"],
  [/heading "Apps\d/u, "the Apps page's count of apps"],
  [/\b\d+ apps? and \d+ accounts?\b/u, "the organisation's count of apps and accounts"],
  [/"name": "Executor"/u, "the default app in a listing"],
];

export const defaultAppShown = (recorded: string) =>
  defaultAppMarks.flatMap(([mark, what]) => (mark.test(recorded) ? [what] : []));

export const provisionsInBackground = (journey: Journey) =>
  journey.instance === "cloud" || journey.npmRegistry !== undefined;

export const checkDefaultAppAbsent = (root: string, journeys: ReadonlyArray<Journey>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const problems: Array<JourneyProblem> = [];
    for (const journey of journeys) {
      if (!provisionsInBackground(journey)) continue;
      const directory = path.join(root, "journeys/test/__journeys__", journey.id);
      const files = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
      for (const file of files.filter((name) => /\.(?:aria\.yml|txt)$/u.test(name))) {
        const recorded = yield* fs
          .readFileString(path.join(directory, file))
          .pipe(Effect.orElseSucceed(() => ""));
        const shown = defaultAppShown(recorded);
        if (shown.length === 0) continue;
        for (const what of shown)
          problems.push({
            journey: journey.id,
            message: `${file} shows ${what}. ${journey.instance === "cloud" ? "On Cloud every new organisation's" : "With the npm registry stand-in, the organisation's"} default app and its account arrive in the background at no moment the product exposes, so what this records depends on how far provisioning has got, and no recording is excused from this rule. Leave the default app out with the declaration's leavesOut (the HTTP API driver applies it to its requests), or checkpoint a page that does not list it (for example the app's own page or its tabs, which list only that app's things); if neither can read the behavior, block it with the provisioning reason ("product defect: nobody can tell when a new organisation is ready …") so it counts with the others`,
          });
      }
    }
    return problems;
  });
