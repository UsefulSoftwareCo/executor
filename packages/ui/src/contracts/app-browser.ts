import type {
  AppSkillCatalog,
  AppSkillBundle,
  HostedWorkflow,
  WorkflowRunPage,
  WorkflowRunId,
  VersionId,
} from "@executor-js/sdk";
import type { Cause } from "effect";
import { Atom } from "effect/reactivity";
import { hydrated } from "./http.ts";
import { acknowledgedQuery } from "./mutations.ts";
import type { Query } from "./dashboard.ts";

export interface SkillBindings<E> {
  readonly skills: Query<AppSkillCatalog, E>;
  readonly bundle: Query<AppSkillBundle, E>;
}
export interface WorkflowBindings<E> {
  readonly workflows: Query<readonly HostedWorkflow[], E>;
  readonly runs: (
    workflow: string | undefined,
    cursor: WorkflowRunId | undefined,
  ) => Query<WorkflowRunPage, E>;
}

type SkillRequest<T> = {
  readonly params: T;
  readonly query: { readonly version: VersionId | undefined };
};

export const makeSkillAtoms = <T, E>(options: {
  readonly skills: (request: SkillRequest<T>) => Query<AppSkillCatalog, E>;
  readonly bundle: (request: SkillRequest<T>) => Query<AppSkillBundle, E>;
  readonly retainFailure: (cause: Cause.Cause<E>) => boolean;
}) => {
  const family = <A>(query: (request: SkillRequest<T>) => Query<A, E>) =>
    Atom.family((request: SkillRequest<T>) =>
      acknowledgedQuery(query(hydrated(request)), options.retainFailure),
    );
  const skills = family(options.skills);
  const bundle = family(options.bundle);
  const bindings = (params: T, version: VersionId | undefined): SkillBindings<E> => {
    const request = { params, query: { version } };
    return { skills: skills(request), bundle: bundle(request) };
  };
  const refresh = (get: Atom.FnContext, params: T, version: VersionId | undefined) => {
    const current = bindings(params, version);
    get.refresh(current.skills);
    get.refresh(current.bundle);
  };
  return { bindings, refresh };
};
