export type WorkspaceClosure = { readonly dir: string; readonly closure: ReadonlyArray<string> };

const listed = (items: ReadonlyArray<string>) =>
  items.length <= 3
    ? items.join(", ")
    : `${items.slice(0, 3).join(", ")} and ${items.length - 3} more`;

export const testChangeRelation = (input: {
  readonly file: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly workspaces: ReadonlyArray<WorkspaceClosure>;
}): string | undefined => {
  if (input.changedFiles.includes(input.file)) return undefined;
  const own = input.workspaces
    .filter((workspace) => input.file.startsWith(`${workspace.dir}/`))
    .toSorted((left, right) => right.dir.length - left.dir.length)[0];
  if (own === undefined) return undefined;
  const inside = (dir: string) =>
    input.changedFiles.some((changed) => changed.startsWith(`${dir}/`));
  const outside = input.changedFiles.filter(
    (changed) =>
      !input.workspaces.some((workspace) => changed.startsWith(`${workspace.dir}/`)) &&
      !changed.endsWith(".md"),
  );
  if (inside(own.dir))
    return `this change touches ${own.dir}, the workspace of ${input.file}, though not the test file itself`;
  const touched = own.closure.filter((dir) => dir !== own.dir && inside(dir));
  if (touched.length > 0)
    return `this change does not touch ${input.file} or ${own.dir}, but ${own.dir} depends on ${listed(touched)}, which it does touch`;
  if (outside.length > 0)
    return `this change touches neither ${input.file} nor any file in ${own.dir} or the workspaces it depends on, but it does change files outside every workspace (${listed(outside)}), which any test can depend on`;
  return `this change touches neither ${input.file} nor any file in ${own.dir} or the workspaces it depends on: a failure that does not follow the change is flaky until shown otherwise`;
};
