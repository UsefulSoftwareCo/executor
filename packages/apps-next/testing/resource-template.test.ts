/** Which addresses belong to a remote server's resource template. */
import { expect, it } from "@effect/vitest";
import { matchesTemplate } from "../src/internal/resource-template.ts";

it("a placeholder stands for one segment and {+name} for any text on one line", () => {
  const page = "notes://pages/{page}";
  expect(matchesTemplate(page, "notes://pages/7")).toBe(true);
  expect(matchesTemplate(page, "notes://pages/Größe 😀")).toBe(true);
  for (const uri of ["notes://pages/", "notes://pages/7/8", "notes://page/7", "x notes://pages/7"])
    expect(matchesTemplate(page, uri)).toBe(false);

  const file = "repo://{owner}/{name}/{+path}.md?raw";
  expect(matchesTemplate(file, "repo://acme/app/docs/a.md/b.md?raw")).toBe(true);
  expect(matchesTemplate(file, "repo://acme/app/.md?raw")).toBe(false);
  expect(matchesTemplate(file, "repo://acme/app/a\nb.md?raw")).toBe(false);
});

it("text outside a placeholder is compared as written", () => {
  expect(matchesTemplate("a.b+(c)[{id}]", "a.b+(c)[1]")).toBe(true);
  expect(matchesTemplate("a.b+(c)[{id}]", "aXb+(c)[1]")).toBe(false);
  expect(matchesTemplate("plain://only", "plain://only")).toBe(true);
  expect(matchesTemplate("open://{id", "open://{id")).toBe(true);
  expect(matchesTemplate("open://{}", "open://{}")).toBe(true);
});

it("a long address with several placeholders is matched whole", () => {
  const folders = "folder/".repeat(500);
  const template = "files://{+root}/{+from}/{+to}/{name}.txt";
  expect(matchesTemplate(template, `files://${folders}report.txt`)).toBe(true);
  expect(matchesTemplate(template, `files://${folders}report.pdf`)).toBe(false);
});
