import { useId, type ReactNode } from "react";
import { Checkbox } from "../components/checkbox.tsx";
import { DisabledTooltip } from "../components/disabled-tooltip.tsx";

const reasons = {
  edited: "Off because this app has been edited.",
  "older-version": "Off because someone went back to an older version of this app.",
  "background-work": "Off because this app has a schedule, webhook or workflow run.",
  "unknown-version":
    "Off because Executor can't tell which catalog version this app is. To get automatic updates, add the app from the catalog again.",
};

export type AutomaticUpdatesState = "on" | "off" | keyof typeof reasons;

const text = "mt-2 text-xs leading-5 text-muted-foreground";

export function AutomaticUpdatesSection({ children }: { readonly children: ReactNode }) {
  return (
    <section aria-label="Automatic updates" className="rounded-lg border p-5">
      <h3 className="text-sm font-medium">Automatic updates</h3>
      {children}
    </section>
  );
}

export function AutomaticUpdates({
  state,
  saving,
  failure,
  disabledReason,
  onEnabledChange,
}: {
  readonly state: AutomaticUpdatesState;
  readonly saving: boolean;
  readonly failure?: ReactNode;
  readonly disabledReason?: string | undefined;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  const id = useId();
  if (state !== "on" && state !== "off")
    return (
      <AutomaticUpdatesSection>
        <p className={text}>{reasons[state]}</p>
      </AutomaticUpdatesSection>
    );
  return (
    <section
      aria-label="Automatic updates"
      className="flex items-start gap-3 rounded-lg border p-5"
    >
      <DisabledTooltip reason={disabledReason}>
        <Checkbox
          id={id}
          className="mt-0.5"
          checked={state === "on"}
          disabled={saving || disabledReason !== undefined}
          onCheckedChange={(checked) => onEnabledChange(checked === true)}
        />
      </DisabledTooltip>
      <div className="min-w-0">
        <h3 className="text-sm font-medium">
          <label htmlFor={id}>Automatic updates</label>
        </h3>
        <p className={text}>Get updates to this app automatically.</p>
        {failure && <div className="mt-3">{failure}</div>}
      </div>
    </section>
  );
}
