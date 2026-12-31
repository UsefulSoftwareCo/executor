import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { readOpeners } from "./early-openers.ts";
import declarations from "./early-openers.verifies.ts";

const componentFolder = "packages/ui/src/implementation/components";
const dashboardFolder = "packages/ui/src/implementation/dashboard";

tests(declarations, {
  "held-buttons-only-open": property(
    {},
    () =>
      Effect.gen(function* () {
        const { openers, marked, indirect } = yield* Effect.sync(readOpeners);
        expect(openers.length).toBeGreaterThan(0);
        expect(indirect).toEqual([]);
        const setupTab = (method: string) => ({
          opener: `${dashboardFolder}/connect.tsx pressIdentity="setup ${method}"`,
          does: [`data-product-action="select_${method}"`],
        });
        expect(
          openers
            .filter(({ does }) => does.length > 0)
            .toSorted((a, b) => a.opener.localeCompare(b.opener)),
        ).toEqual([
          setupTab("command"),
          setupTab("prompt"),
          setupTab("token"),
          setupTab("url"),
          {
            opener: `${dashboardFolder}/support-dialog.tsx pressIdentity="support"`,
            does: ["captureSupportOpened"],
          },
        ]);
        const byFile = marked.toSorted((a, b) => a.file.localeCompare(b.file));
        expect(byFile).toEqual([
          { file: `${componentFolder}/dialog.tsx`, tag: "DialogPrimitive.Trigger", does: [] },
          {
            file: `${componentFolder}/dropdown-menu.tsx`,
            tag: "DropdownMenuPrimitive.Trigger",
            does: [],
          },
          { file: `${componentFolder}/popover.tsx`, tag: "PopoverPrimitive.Trigger", does: [] },
          { file: `${componentFolder}/tabs.tsx`, tag: "TabsPrimitive.Trigger", does: [] },
        ]);
      }),
    { runs: 1 },
  ),
});
