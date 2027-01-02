import { useId, useRef, useState, type ComponentType } from "react";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { GrantId } from "@executor-js/mcp-auth";
import type { ConnectedAgent, ConnectedAgentAccess } from "@executor-js/mcp-auth/agents";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import { Button } from "../components/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/dialog.tsx";
import { Input } from "../components/input.tsx";
import { LocalTime, RelativeTime, shortMoment } from "../components/local-time.tsx";
import { Skeleton } from "../components/skeleton.tsx";
import { AgentIcon } from "./agent-icon.tsx";
import { QueryView } from "./context.tsx";
import { useSettled } from "../hooks/settle.ts";

const agentName = (agent: ConnectedAgent) => agent.name?.trim() || "Unnamed MCP client";

const displayName = (agent: ConnectedAgent) => agent.displayName ?? agentName(agent);

const accessLabel = (access: ConnectedAgentAccess) => {
  switch (access.kind) {
    case "all":
      return "Every app";
    case "tools":
      return `Selected tools in ${access.apps} ${access.apps === 1 ? "app" : "apps"}`;
    case "connection":
      return `Scoped connection: ${access.name}`;
    case "api":
      return "Executor API";
    case "desktop":
      return "Executor desktop sign-in";
  }
};

export function ConnectedAgents<E, EL extends E, ER extends E, EN>({
  query,
  revoke,
  rename,
  Failure,
}: {
  readonly query: Query<readonly ConnectedAgent[], EL>;
  readonly rename: (agent: GrantId) => Atom.AtomResultFn<string | null, void, EN>;
  readonly revoke: Atom.AtomResultFn<GrantId, void, ER>;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const revokeDetails = useId();
  const revokeWarning = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [revoking, setRevoking] = useState<ConnectedAgent>();
  const [renaming, setRenaming] = useState<ConnectedAgent>();
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    const button = opener.current;
    (button?.isConnected ? button : heading.current)?.focus({ preventScroll: true });
  };
  const submit = useSettled(useAtomSet(revoke, { mode: "promiseExit" }));
  const state = useAtomValue(revoke);
  return (
    <section aria-label="Connected agents" className="mt-10">
      <div className="mb-2 flex h-6 items-center">
        <h2 ref={heading} tabIndex={-1} className="text-xs font-medium text-muted-foreground">
          Connected agents
        </h2>
      </div>
      <QueryView<readonly ConnectedAgent[], E>
        query={query}
        Failure={Failure}
        pending={<ConnectedAgentsSkeleton />}
      >
        {(agents) =>
          agents.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">
              No agent is connected. Agents that sign in with the MCP URL appear here.
            </p>
          ) : (
            <ul className="divide-y border-y">
              {agents.map((agent) => (
                <AgentRow
                  key={agent.id}
                  agent={agent}
                  onRename={(button) => {
                    opener.current = button;
                    setRenaming(agent);
                  }}
                  onRevoke={(button) => {
                    opener.current = button;
                    setRevoking(agent);
                  }}
                />
              ))}
            </ul>
          )
        }
      </QueryView>
      {renaming && (
        <RenameAgent
          agent={renaming}
          rename={rename(renaming.id)}
          onClose={() => setRenaming(undefined)}
          restoreFocus={restoreFocus}
        />
      )}
      <Dialog
        open={revoking !== undefined}
        onOpenChange={(open) => {
          if (!open && !state.waiting) setRevoking(undefined);
        }}
      >
        <DialogContent
          aria-describedby={`${revokeDetails} ${revokeWarning}`}
          onCloseAutoFocus={restoreFocus}
        >
          <DialogHeader className="text-left">
            <DialogTitle className="pr-6 leading-snug wrap-anywhere">
              Revoke {revoking === undefined ? "" : displayName(revoking)}?
            </DialogTitle>
            {revoking && (
              <AgentDetails
                id={revokeDetails}
                agent={revoking}
                showProgram={!!revoking.displayName}
              />
            )}
            <DialogDescription id={revokeWarning}>
              {revoking?.access.kind === "desktop"
                ? "The Executor desktop app is signed out of your account, including the windows it opened. To use this server there again, sign in from the desktop app."
                : "This agent loses access immediately. To use Executor again, it must sign in and be approved again."}
            </DialogDescription>
          </DialogHeader>
          {AsyncResult.isFailure(state) && <Failure cause={state.cause} />}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={state.waiting}
              onClick={() => setRevoking(undefined)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={state.waiting}
              disabled={state.waiting}
              onClick={async () => {
                if (revoking === undefined) return;
                if (Exit.isSuccess(await submit(revoking.id))) setRevoking(undefined);
              }}
            >
              Revoke agent
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function AgentDetails({
  agent,
  showProgram,
  id,
}: {
  readonly id?: string;
  readonly agent: ConnectedAgent;
  readonly showProgram: boolean;
}) {
  return (
    <p id={id} className="text-xs text-muted-foreground wrap-anywhere">
      {showProgram && <>{agentName(agent)} · </>}
      <span className="inline-block max-w-full">{accessLabel(agent.access)}</span>
      {agent.lastActiveAt !== null && (
        <span className="max-[740px]:block">
          <span className="max-[740px]:hidden">{" · "}</span>
          Last used <RelativeTime value={agent.lastActiveAt} />
        </span>
      )}
      <span className="max-[740px]:block">
        <span className="max-[740px]:hidden">{" · "}</span>
        Connected <LocalTime value={agent.connectedAt} options={shortMoment} />
      </span>
    </p>
  );
}

function RenameAgent<E>({
  agent,
  rename,
  onClose,
  restoreFocus,
}: {
  readonly agent: ConnectedAgent;
  readonly rename: Atom.AtomResultFn<string | null, void, E>;
  readonly onClose: () => void;
  readonly restoreFocus: (event: Event) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const description = useId();
  const original = agentName(agent);
  const current = displayName(agent);
  const [draft, setDraft] = useState(current);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = useSettled(useAtomSet(rename, { mode: "promiseExit" }));
  const next = draft.trim();
  const disabled = !next || pending;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !pending) onClose();
      }}
    >
      <DialogContent aria-describedby={description} onCloseAutoFocus={restoreFocus}>
        <div className="space-y-2">
          <DialogTitle className="pr-6">Rename agent</DialogTitle>
          <AgentDetails agent={agent} id={description} showProgram />
        </div>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (disabled) return;
            if (next === current) return onClose();
            setPending(true);
            setFailed(false);
            const result = await submit(next === original ? null : next);
            setPending(false);
            if (Exit.isFailure(result)) setFailed(true);
            else onClose();
          }}
        >
          <div className="space-y-2.25">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={inputId} className="text-[13px] font-medium">
                Agent name
              </label>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs text-muted-foreground max-[740px]:-my-2"
                disabled={pending || draft === original}
                onClick={() => {
                  setDraft(original);
                  input.current?.focus();
                }}
              >
                Use original name
              </Button>
            </div>
            <Input
              ref={input}
              id={inputId}
              autoFocus
              value={draft}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setDraft(event.target.value)}
              required
              pattern=".*\S.*"
              maxLength={120}
              disabled={pending}
            />
          </div>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              Could not save name.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button loading={pending} disabled={disabled}>
              Save name
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AgentRow({
  agent,
  onRename,
  onRevoke,
}: {
  readonly agent: ConnectedAgent;
  readonly onRename: (button: HTMLButtonElement) => void;
  readonly onRevoke: (button: HTMLButtonElement) => void;
}) {
  const details = useId();
  const name = displayName(agent);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-1 py-3 max-[740px]:grid-cols-[auto_minmax(0,1fr)]">
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-border bg-background max-[740px]:self-start">
        <AgentIcon name={agent.name} icon={agent.icon} className="size-4.5" />
      </span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-[13px] font-medium wrap-anywhere" title={name}>
          {name}
        </p>
        <AgentDetails agent={agent} showProgram={!!agent.displayName} id={details} />
      </div>
      <div className="flex items-center gap-2 max-[740px]:col-start-2">
        <Button
          variant="outline"
          size="sm"
          aria-describedby={details}
          onClick={(event) => onRename(event.currentTarget)}
        >
          Rename<span className="sr-only"> {name}</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-describedby={details}
          onClick={(event) => onRevoke(event.currentTarget)}
        >
          Revoke<span className="sr-only"> {name}</span>
        </Button>
      </div>
    </li>
  );
}

function ConnectedAgentsSkeleton() {
  return (
    <div role="status" aria-label="Loading connected agents" className="divide-y border-y">
      <div aria-hidden className="flex items-center gap-3 px-1 py-3">
        <Skeleton className="size-8 rounded-[8px]" />
        <div className="min-w-0 flex-1 space-y-2 py-px">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-2.5 w-64 max-w-[70%]" />
        </div>
        <Skeleton className="h-8 w-16" />
      </div>
      <span className="sr-only">Loading connected agents…</span>
    </div>
  );
}
