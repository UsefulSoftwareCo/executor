import { useState, type ComponentType, type ReactNode } from "react";
import { LocalTime, shortMoment } from "../components/local-time.tsx";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import { EmptyState } from "./empty-state.tsx";
import { QueryView } from "./context.tsx";
import { AppRunsHeading } from "./app-records-heading.tsx";
import { RunsLoading, RunsPreviewLoading } from "./app-browser-loading.tsx";

export type RunStatusView =
  | "running"
  | "sleeping"
  | "waiting"
  | "suspended"
  | "cancelling"
  | "parked"
  | "retrying"
  | "skipped"
  | "failed"
  | "completed"
  | "cancelled";

export interface RunErrorView {
  readonly tag: string | null;
  readonly message: string;
}

export interface RunSummaryView {
  readonly run: string;
  readonly kind: "workflow" | "scheduled";
  readonly name: string;
  readonly status: RunStatusView;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly wakeAt: string | null;
  readonly executions: number;
  readonly error: RunErrorView | null;
  readonly caller: string | null;
  readonly forUser: string | null;
}

export interface RunPeople {
  readonly loading?: boolean;
  readonly nameOf: (user: string) => string | undefined;
  readonly choices?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly selected?: string | undefined;
  readonly choose?: (user: string | undefined) => void;
  readonly selectedFor?: string | undefined;
  readonly chooseFor?: (user: string | undefined) => void;
}

const memberName = (user: string, people: RunPeople | undefined): ReactNode =>
  people?.nameOf(user) ??
  (people?.loading ? (
    <span
      data-slot="skeleton"
      className="inline-block h-3 w-20 animate-pulse rounded-md bg-accent align-middle"
    />
  ) : (
    `Someone no longer in the organization (${user})`
  ));

const runPerson = (caller: string | null, people: RunPeople | undefined): ReactNode =>
  caller === null ? "No one (started by the app)" : memberName(caller, people);

export interface RunStepView {
  readonly step: string;
  readonly attempts: number;
  readonly status: "ok" | "error" | "suspended";
  readonly durationMs: number;
  readonly error: RunErrorView | null;
}

export interface RunDetailView extends RunSummaryView {
  readonly steps: readonly RunStepView[];
  readonly actions: readonly ("cancel" | "rerun")[];
}

const statuses: Record<RunStatusView, string> = {
  running: "Running",
  sleeping: "Sleeping",
  waiting: "Waiting",
  suspended: "Suspended",
  cancelling: "Cancelling",
  parked: "Parked",
  retrying: "Retrying",
  skipped: "Skipped",
  failed: "Failed",
  completed: "Complete",
  cancelled: "Cancelled",
};

const statusClass = (status: RunStatusView) =>
  status === "completed"
    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
    : status === "failed"
      ? "bg-destructive/10 text-destructive"
      : "bg-muted text-muted-foreground";

export function AppRuns<E>({
  runs,
  detail,
  actions,
  Failure,
  people,
}: {
  readonly runs: Query<{ readonly runs: readonly RunSummaryView[] }, E>;
  readonly detail: (run: string) => Query<RunDetailView, E>;
  readonly actions: (run: RunDetailView) => ReactNode;
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly people?: RunPeople | undefined;
}) {
  const [selected, setSelected] = useState<string>();
  return (
    <section aria-label="App runs" className="min-h-full p-5 min-[900px]:p-7">
      <AppRunsHeading>
        {people?.choices !== undefined && people.choose !== undefined && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Started by
            <select
              aria-label="Started by"
              className="h-7.5 w-60 truncate rounded-md border bg-background px-2 py-1 text-sm text-foreground"
              value={people.selected ?? ""}
              onChange={(event) => people.choose?.(event.target.value || undefined)}
            >
              <option value="">Everyone</option>
              {people.choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {people?.choices !== undefined && people.chooseFor !== undefined && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            For
            <select
              aria-label="For"
              className="h-7.5 w-60 truncate rounded-md border bg-background px-2 py-1 text-sm text-foreground"
              value={people.selectedFor ?? ""}
              onChange={(event) => people.chooseFor?.(event.target.value || undefined)}
            >
              <option value="">Everyone</option>
              {people.choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </AppRunsHeading>
      <QueryView query={runs} Failure={Failure} pending={<RunsLoading />}>
        {({ runs: items }) =>
          items.length === 0 ? (
            <EmptyState title="No runs yet">
              Workflow runs and scheduled jobs will appear here once they start.
            </EmptyState>
          ) : (
            <div>
              <div className="hidden grid-cols-[minmax(0,1fr)_100px_150px] gap-4 border-b px-3 pb-3 text-xs text-muted-foreground min-[640px]:grid">
                <span>Run</span>
                <span>Status</span>
                <span>Started</span>
              </div>
              <div className="divide-y border-b">
                {items.map((run) => (
                  <div key={run.run}>
                    <button
                      type="button"
                      onClick={() => setSelected(selected === run.run ? undefined : run.run)}
                      aria-expanded={selected === run.run}
                      aria-label={`View ${run.name} run: ${statuses[run.status]}`}
                      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-4 text-left hover:bg-muted/40 aria-expanded:bg-muted/40 min-[640px]:grid-cols-[minmax(0,1fr)_100px_150px]"
                    >
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-medium">{run.name}</span>
                        <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                          {run.kind === "scheduled" ? "Scheduled job" : "Workflow"}
                          {run.forUser !== null && <> · For {memberName(run.forUser, people)}</>} ·
                          Started by{" "}
                          {run.caller === null ? "the app" : runPerson(run.caller, people)}
                        </span>
                      </span>
                      <span
                        className={`w-fit rounded-full px-2 py-1 text-[11px] font-medium ${statusClass(run.status)}`}
                      >
                        {statuses[run.status]}
                      </span>
                      <span className="col-span-2 text-xs text-muted-foreground min-[640px]:col-span-1">
                        <LocalTime
                          value={new Date(run.startedAt)}
                          options={shortMoment}
                          title={{}}
                        />
                      </span>
                    </button>
                    {selected === run.run && (
                      <section aria-label="Run details" className="space-y-5 bg-muted/20 px-5 py-5">
                        <QueryView query={detail(run.run)} Failure={Failure}>
                          {(found) => (
                            <>
                              {actions(found)}
                              {found.forUser !== null && (
                                <p className="text-sm">For: {memberName(found.forUser, people)}</p>
                              )}
                              <p className="text-sm">
                                Started by: {runPerson(found.caller, people)}
                              </p>
                              {found.error !== null && (
                                <p className="text-sm text-destructive">
                                  Failure reason: {found.error.message}
                                </p>
                              )}
                              {found.status === "sleeping" && found.wakeAt !== null && (
                                <p className="text-sm">
                                  Wakes{" "}
                                  <LocalTime
                                    value={new Date(found.wakeAt)}
                                    options={shortMoment}
                                    title={{}}
                                  />
                                </p>
                              )}
                              <div>
                                <h4 className="mb-3 text-xs font-medium text-muted-foreground">
                                  Steps
                                </h4>
                                {found.steps.length === 0 ? (
                                  <p className="text-sm text-muted-foreground">No steps yet.</p>
                                ) : (
                                  <ol className="divide-y rounded-md border bg-background text-sm">
                                    {found.steps.map((step) => (
                                      <li
                                        key={step.step}
                                        className="flex items-center justify-between gap-4 px-3 py-2"
                                      >
                                        <span className="min-w-0 break-words">{step.step}</span>
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                          {step.status === "ok"
                                            ? "Done"
                                            : step.status === "error"
                                              ? "Failed"
                                              : "Suspended"}
                                          {step.attempts > 1
                                            ? ` after ${step.attempts} attempts`
                                            : ""}
                                        </span>
                                      </li>
                                    ))}
                                  </ol>
                                )}
                              </div>
                            </>
                          )}
                        </QueryView>
                      </section>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )
        }
      </QueryView>
    </section>
  );
}

export function AppRunsPreview<E>({
  runs,
  Failure,
}: {
  readonly runs: Query<{ readonly runs: readonly RunSummaryView[] }, E>;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  return (
    <QueryView query={runs} Failure={Failure} pending={<RunsPreviewLoading />}>
      {({ runs: items }) =>
        items.length === 0 ? (
          <EmptyState size="card" heading="h3" title="No runs yet">
            Workflow runs and scheduled jobs appear here once they start.
          </EmptyState>
        ) : (
          <ul className="divide-y">
            {items.slice(0, 4).map((run) => (
              <li key={run.run} className="flex items-center justify-between gap-3 py-3.5">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium" title={run.name}>
                    {run.name}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {run.kind === "scheduled" ? "Scheduled job" : "Workflow"}
                  </span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-medium ${statusClass(run.status)}`}
                >
                  {statuses[run.status]}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </QueryView>
  );
}
