import { useState, type ComponentType } from "react";
import { LocalTime, shortMoment } from "../components/local-time.tsx";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import { EmptyState } from "./empty-state.tsx";
import { QueryView } from "./context.tsx";
import { AppCallsHeading } from "./app-records-heading.tsx";
import { CallsLoading } from "./app-browser-loading.tsx";

export type CallOutcomeView =
  | "ok"
  | "tool_error"
  | "error"
  | "crashed"
  | "cut_off"
  | "refused"
  | "awaiting_approval"
  | "approved"
  | "denied"
  | "undelivered"
  | "unknown"
  | "running";

export interface CallSummaryView {
  readonly id: string;
  readonly kind: string;
  readonly name: string | null;
  readonly caller: string | null;
  readonly trace: string | null;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly outcome: CallOutcomeView;
  readonly error: { readonly tag: string | null; readonly message: string | null } | null;
}

export interface TraceSpanView {
  readonly span: string;
  readonly parent: string | null;
  readonly name: string;
  readonly durationMs: number;
  readonly status: "ok" | "error" | "interrupted";
}

export interface TraceLogView {
  readonly time: string;
  readonly level: string;
  readonly message: string;
}

export interface TraceView {
  readonly spans: readonly TraceSpanView[];
  readonly logs: readonly TraceLogView[];
}

const outcomes: Record<CallOutcomeView, string> = {
  ok: "Succeeded",
  tool_error: "Tool error",
  error: "Failed",
  crashed: "Crashed",
  cut_off: "Cut off",
  refused: "Refused",
  awaiting_approval: "Waiting for approval",
  approved: "Approved",
  running: "Running",
  denied: "Denied",
  undelivered: "Answered, not delivered",
  unknown: "Ended, outcome not known",
};

const kinds: Record<string, string> = {
  tool: "Tool call",
  mcp: "MCP request",
  request: "Request",
  wake: "Background work",
  migrate: "Migration",
  hook: "Account hook",
  "run-control": "Run control",
  query: "Query",
  internal: "Internal",
};

const callName = (call: CallSummaryView) =>
  call.kind === "wake" || call.name === null ? (kinds[call.kind] ?? call.kind) : call.name;

const callDuration = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

const callSummary = (call: CallSummaryView) => {
  const duration = callDuration(call.durationMs);
  return call.kind === "wake" ? duration : `${kinds[call.kind] ?? call.kind} · ${duration}`;
};

const depthOf = (spans: readonly TraceSpanView[], span: TraceSpanView) => {
  let depth = 0;
  for (
    let parent = spans.find((item) => item.span === span.parent);
    parent !== undefined && depth < 12;
    parent = spans.find((item) => item.span === parent?.parent)
  )
    depth += 1;
  return depth;
};

export function AppCalls<E>({
  calls,
  trace,
  Failure,
}: {
  readonly calls: Query<{ readonly calls: readonly CallSummaryView[] }, E>;
  readonly trace: (trace: string) => Query<TraceView, E>;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  const [selected, setSelected] = useState<string>();
  return (
    <section aria-label="App calls" className="min-h-full p-5 min-[900px]:p-7">
      <AppCallsHeading />
      <QueryView query={calls} Failure={Failure} pending={<CallsLoading />}>
        {({ calls: items }) =>
          items.length === 0 ? (
            <EmptyState title="No calls yet">
              Tool calls, requests and background work will appear here as they happen.
            </EmptyState>
          ) : (
            <div>
              <div className="hidden grid-cols-[minmax(0,1fr)_110px_150px] gap-4 border-b px-3 pb-3 text-xs text-muted-foreground min-[640px]:grid">
                <span>Call</span>
                <span>Outcome</span>
                <span>When</span>
              </div>
              <div className="divide-y border-b">
                {items.map((call) => (
                  <div key={call.id}>
                    <button
                      type="button"
                      disabled={call.trace === null}
                      onClick={() => setSelected(selected === call.id ? undefined : call.id)}
                      aria-expanded={selected === call.id}
                      aria-label={`View ${callName(call)}: ${outcomes[call.outcome]}`}
                      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-4 text-left hover:bg-muted/40 aria-expanded:bg-muted/40 min-[640px]:grid-cols-[minmax(0,1fr)_110px_150px]"
                    >
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-medium">
                          {callName(call)}
                        </span>
                        <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                          {callSummary(call)}
                        </span>
                      </span>
                      <span
                        className={`w-fit rounded-full px-2 py-1 text-[11px] font-medium ${call.outcome === "ok" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : call.outcome === "awaiting_approval" || call.outcome === "denied" || call.outcome === "running" ? "bg-muted text-muted-foreground" : "bg-destructive/10 text-destructive"}`}
                      >
                        {outcomes[call.outcome]}
                      </span>
                      <span className="col-span-2 text-xs text-muted-foreground min-[640px]:col-span-1">
                        <LocalTime
                          value={new Date(call.startedAt)}
                          options={shortMoment}
                          title={{}}
                        />
                      </span>
                    </button>
                    {selected === call.id && call.trace !== null && (
                      <section aria-label="Call trace" className="space-y-5 bg-muted/20 px-5 py-5">
                        {call.error !== null && call.error.message !== null && (
                          <p className="text-sm text-destructive">{call.error.message}</p>
                        )}
                        <QueryView query={trace(call.trace)} Failure={Failure}>
                          {(found) => (
                            <>
                              <div>
                                <h4 className="mb-3 text-xs font-medium text-muted-foreground">
                                  Spans
                                </h4>
                                <ol className="divide-y rounded-md border bg-background text-sm">
                                  {found.spans.map((span) => (
                                    <li
                                      key={span.span}
                                      className="flex items-center justify-between gap-4 px-3 py-2"
                                    >
                                      <span
                                        className="min-w-0 break-words"
                                        style={{ paddingLeft: depthOf(found.spans, span) * 16 }}
                                      >
                                        {span.name}
                                      </span>
                                      <span
                                        className={`shrink-0 text-xs ${span.status === "ok" ? "text-muted-foreground" : "text-destructive"}`}
                                      >
                                        {Math.round(span.durationMs)} ms
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                              </div>
                              {found.logs.length > 0 && (
                                <div>
                                  <h4 className="mb-3 text-xs font-medium text-muted-foreground">
                                    Logs
                                  </h4>
                                  <ol className="divide-y rounded-md border bg-background font-mono text-xs">
                                    {found.logs.map((log, index) => (
                                      <li key={index} className="flex gap-3 px-3 py-2">
                                        <span className="shrink-0 text-muted-foreground">
                                          {log.level}
                                        </span>
                                        <span className="min-w-0 whitespace-pre-wrap break-words">
                                          {log.message}
                                        </span>
                                      </li>
                                    ))}
                                  </ol>
                                </div>
                              )}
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
