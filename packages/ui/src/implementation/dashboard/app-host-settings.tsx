import { useState, type ComponentType } from "react";
import { Button } from "../components/button.tsx";
import { Skeleton } from "../components/skeleton.tsx";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import { EmptyState } from "./empty-state.tsx";
import { QueryView } from "./context.tsx";

export interface AppHostSettingView {
  readonly name: string;
  readonly kind: "text" | "secret" | "generated";
  readonly label: string | null;
  readonly description: string | null;
  readonly checked: boolean;
  readonly set: boolean;
  readonly value: string | null;
}

export interface AppHostSettingActions {
  readonly save: (name: string, value: string) => Promise<unknown>;
  readonly check: (
    name: string,
  ) => Promise<{ readonly status: string; readonly message: string | null } | undefined>;
}

function SettingRow({
  setting,
  actions,
  refused,
}: {
  readonly setting: AppHostSettingView;
  readonly actions: AppHostSettingActions;
  readonly refused: string | undefined;
}) {
  const [value, setValue] = useState(setting.value ?? "");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ status: string; message: string | null }>();
  const title = setting.label ?? setting.name;
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">
            {setting.name} ·{" "}
            {setting.kind === "generated"
              ? "made by Executor"
              : setting.set
                ? "set"
                : "not set yet"}
          </span>
        </span>
        {setting.checked && (
          <Button
            variant="outline"
            size="sm"
            disabledReason={refused}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void actions
                .check(setting.name)
                .then(setChecked)
                .finally(() => setBusy(false));
            }}
          >
            Check
          </Button>
        )}
      </div>
      {setting.description !== null && (
        <p className="text-xs text-muted-foreground">{setting.description}</p>
      )}
      {setting.kind !== "generated" && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            void actions
              .save(setting.name, value)
              .then(() => {
                if (setting.kind === "secret") setValue("");
              })
              .finally(() => setBusy(false));
          }}
        >
          <input
            aria-label={title}
            type={setting.kind === "secret" ? "password" : "text"}
            className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
            placeholder={setting.kind === "secret" && setting.set ? "Saved; paste to replace" : ""}
            value={value}
            disabled={refused !== undefined}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button type="submit" size="sm" disabledReason={refused} disabled={busy || value === ""}>
            Save
          </Button>
        </form>
      )}
      {checked !== undefined && (
        <p
          role="status"
          className={`text-xs ${checked.status === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}
        >
          {checked.status === "ok"
            ? "The app accepts it."
            : (checked.message ?? "The check failed.")}
        </p>
      )}
    </li>
  );
}

export function AppHostSettings<E>({
  settings,
  Failure,
  actions,
  canManage,
  manageReason,
}: {
  readonly settings: Query<{ readonly settings: readonly AppHostSettingView[] }, E>;
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly actions: AppHostSettingActions;
  readonly canManage: boolean;
  readonly manageReason: string;
}) {
  return (
    <section aria-label="Settings the app declares" className="space-y-4">
      <h3 className="text-sm font-medium">Settings</h3>
      <QueryView
        query={settings}
        Failure={Failure}
        pending={
          <div role="status" aria-label="Loading settings" className="rounded-lg border px-4 py-3">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="mt-2 h-8 w-full" />
          </div>
        }
      >
        {({ settings: declared }) =>
          declared.length === 0 ? (
            <EmptyState size="card" heading="h3" title="This app declares no settings" />
          ) : (
            <ul className="divide-y rounded-lg border">
              {declared.map((setting) => (
                <SettingRow
                  key={setting.name}
                  setting={setting}
                  actions={actions}
                  refused={canManage ? undefined : manageReason}
                />
              ))}
            </ul>
          )
        }
      </QueryView>
    </section>
  );
}
