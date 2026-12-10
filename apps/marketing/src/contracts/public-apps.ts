import {
  type PackageName,
  type Publication,
  type Registry,
  parseRegistryListingSegments,
  registryListingLookupNames,
  remoteRegistry,
} from "@executor-js/sdk/core";
import { Data, Effect, Layer, Option } from "effect";
import { Atom } from "effect/reactivity";

const runtime = Atom.runtime(Layer.empty);
const registry = () => remoteRegistry(import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN);
export const publicApps = runtime
  .atom(Effect.suspend(() => registry().list()))
  .pipe(Atom.refreshOnWindowFocus);
export const readPublicApp = (client: Pick<Registry, "list">, name: PackageName) =>
  Effect.gen(function* () {
    for (const candidate of registryListingLookupNames(name)) {
      const listings = yield* client.list(candidate);
      const found = listings.find((item) => item.name === candidate);
      if (found !== undefined) return [found] as ReadonlyArray<Publication>;
    }
    return [] as ReadonlyArray<Publication>;
  });
export const publicApp = Atom.family((name: PackageName) =>
  runtime
    .atom(Effect.suspend(() => readPublicApp(registry(), name)))
    .pipe(Atom.refreshOnWindowFocus),
);
class SnapshotReference extends Data.Class<{ readonly name: string; readonly commit: string }> {}
const snapshots = Atom.family((reference: SnapshotReference) =>
  runtime.atom(Effect.suspend(() => registry().snapshot(reference.name, reference.commit))),
);
export const publicAppFiles = (name: string, commit: string) =>
  snapshots(new SnapshotReference({ name, commit }));
export function publicAppsLocation(
  pathname: string,
):
  | { readonly kind: "directory" }
  | { readonly kind: "app"; readonly name: PackageName }
  | { readonly kind: "invalid" } {
  if (pathname === "/apps" || pathname === "/apps/") return { kind: "directory" };
  const match = /^\/apps\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  const rawScope = match?.[1];
  const rawApp = match?.[2];
  if (rawScope === undefined || rawApp === undefined) return { kind: "invalid" };
  const name = parseRegistryListingSegments(rawScope, rawApp);
  return Option.isSome(name) ? { kind: "app", name: name.value } : { kind: "invalid" };
}
