import type { CommitSha, ContractDiff, SurfaceDiff } from "../contracts/proof-manifest.ts";

const surfaceName = (root: string, path: string) => {
  const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  return relative.replace(/\.[a-z0-9]+$/u, "");
};

export const parseContractDiff = (
  root: string,
  base: CommitSha,
  head: CommitSha,
  patch: string,
): ContractDiff => {
  const surfaces = new Map<string, { added: Array<string>; removed: Array<string> }>();
  let current: { added: Array<string>; removed: Array<string> } | undefined;
  let oldPath = "";
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = undefined;
      continue;
    }
    if (line.startsWith("--- ")) {
      oldPath = line.slice(4).replace(/^a\//u, "");
      continue;
    }
    if (line.startsWith("+++ ")) {
      const newPath = line.slice(4).replace(/^b\//u, "");
      const path = newPath === "/dev/null" ? oldPath : newPath;
      const name = surfaceName(root, path);
      current = surfaces.get(name) ?? { added: [], removed: [] };
      surfaces.set(name, current);
      continue;
    }
    if (current === undefined || line.startsWith("@@") || line.startsWith("\\")) continue;
    if (line.startsWith("+")) current.added.push(line.slice(1));
    else if (line.startsWith("-")) current.removed.push(line.slice(1));
  }
  const ordered: Array<SurfaceDiff> = [...surfaces.entries()]
    .filter(([, change]) => change.added.length + change.removed.length > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([surface, change]) => ({ surface, added: change.added, removed: change.removed }));
  return { root, base, head, surfaces: ordered };
};
