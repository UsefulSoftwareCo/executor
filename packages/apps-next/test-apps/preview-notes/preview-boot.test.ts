import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildAppPreview, verifyPreview } from "../../../apps-host/scripts/preview-verify.ts";

it("builds with the host's builder and runs offline in a sandboxed frame", async () => {
  const report = await verifyPreview(fileURLToPath(new URL(".", import.meta.url)));
  expect(report.files.map((file) => file.path).sort()).toEqual([
    "_executor/icon.svg",
    "index.html",
    "preview.css",
    "preview.js",
  ]);
  expect(report.who).toBe("Maya Chen");
  expect(report.profile).toBe("Welcome back, maya-chen");
  expect(report.seeded).toEqual([
    "Plan the spring launch",
    "Draft the onboarding email",
    "Review the launch checklist with Leo",
  ]);
  expect(report.searched).toEqual([
    "Plan the spring launch",
    "Review the launch checklist with Leo",
  ]);
  expect(report.added).toContain("Written in the preview");
  expect(report.afterReset).toEqual(report.seeded);
  expect(report.resetMessage).toMatchObject({ type: "apps-preview:reset-done" });
  expect(report.outboundFetch).toMatch(/^refused/u);
  expect(report.opaqueOrigin).toBe("null");
  expect([...report.requests].sort()).toEqual([
    "/",
    "/_preview/sqlite3.js",
    "/preview/index.html",
    "/preview/preview.css",
    "/preview/preview.js",
  ]);
  expect(report.errors).toEqual([]);
}, 300_000);

it("refuses a server a browser cannot run, saying why, for the deploy's warning", async () => {
  const copy = mkdtempSync(path.join(tmpdir(), "preview-notes-"));
  try {
    cpSync(fileURLToPath(new URL(".", import.meta.url)), copy, { recursive: true });
    appendFileSync(path.join(copy, "index.ts"), '\nimport "node:fs";\n');
    await expect(buildAppPreview(copy)).rejects.toThrow(/node:fs, which a browser cannot run/u);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}, 300_000);
