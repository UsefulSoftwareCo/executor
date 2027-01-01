import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { HeldOrganization } from "@executor-js/hosted-server";
import { Button } from "@executor-js/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@executor-js/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@executor-js/ui/components/dialog";
import { Input } from "@executor-js/ui/components/input";
import { LocalTime } from "@executor-js/ui/components/local-time";
import { accountSettingClass } from "@executor-js/hosted-web/account";
import { useSettled } from "@executor-js/ui/hooks/settle";
import {
  eraseOrganizationAtom,
  heldOrganizationError,
  heldOrganizationsAtom,
  restoreOrganizationAtom,
} from "../../contracts/held-organizations.ts";

const day: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const minute: Intl.DateTimeFormatOptions = { ...day, timeStyle: "short" };

function Held({ organization }: { readonly organization: HeldOrganization }) {
  const navigate = useNavigate();
  const restore = useSettled(
    useAtomSet(restoreOrganizationAtom(organization.deletion), { mode: "promiseExit" }),
  );
  const erase = useSettled(
    useAtomSet(eraseOrganizationAtom(organization.deletion), { mode: "promiseExit" }),
  );
  const restoring = useAtomValue(restoreOrganizationAtom(organization.deletion)).waiting;
  const erasing = useAtomValue(eraseOrganizationAtom(organization.deletion)).waiting;
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const confirmed = confirmation === organization.slug;
  const close = () => {
    setOpen(false);
    setConfirmation("");
    setError(undefined);
  };
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 max-[640px]:basis-full">
          <p className="truncate font-medium">{organization.name}</p>
          <p className="text-muted-foreground">
            Deleted on <LocalTime value={organization.removedAt.epochMilliseconds} options={day} />.
            You can restore it until{" "}
            <LocalTime value={organization.eraseAt.epochMilliseconds} options={minute} />.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Restore ${organization.name}`}
          loading={restoring}
          disabled={erasing}
          onClick={async () => {
            if (restoring || erasing) return;
            setError(undefined);
            const result = await restore(organization);
            if (Exit.isFailure(result)) {
              setError(heldOrganizationError(result.cause));
              return;
            }
            await navigate({
              to: "/org/$organizationSlug/apps",
              params: { organizationSlug: organization.slug },
            });
          }}
        >
          Restore
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive"
          aria-label={`Erase now: ${organization.name}`}
          disabled={restoring}
          onClick={() => setOpen(true)}
        >
          Erase now
        </Button>
      </div>
      {error && !open && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !erasing) close();
        }}
      >
        <DialogContent>
          <DialogTitle>Erase {organization.name} now?</DialogTitle>
          <DialogDescription>
            This skips the days you have left. The organization can't be restored, by you or by us.
            Copies in backups and caches can remain for a while longer.
          </DialogDescription>
          <label className="flex flex-col gap-2 text-[13px]">
            <span>
              Type <span className="font-mono">{organization.slug}</span> to confirm.
            </span>
            <Input
              aria-label="Confirm organization URL"
              value={confirmation}
              onChange={(event) => {
                setConfirmation(event.target.value);
                setError(undefined);
              }}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={erasing}
            />
          </label>
          {error && (
            <p className="auth-error text-destructive text-[13px]" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={erasing} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={erasing}
              disabled={!confirmed}
              onClick={async () => {
                if (erasing || !confirmed) return;
                setError(undefined);
                const result = await erase(organization);
                if (Exit.isFailure(result)) setError(heldOrganizationError(result.cause));
                else close();
              }}
            >
              Erase now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

export function HeldOrganizations() {
  const list = useAtomValue(heldOrganizationsAtom);
  const retry = useAtomRefresh(heldOrganizationsAtom);
  const organizations = Option.getOrUndefined(AsyncResult.value(list))?.organizations;
  const failed = AsyncResult.isFailure(list);
  const listed = organizations !== undefined && organizations.length > 0;
  if (!failed && !listed) return null;
  return (
    <Card className={accountSettingClass}>
      <CardHeader>
        <CardTitle>
          <h2>Deleted organizations</h2>
        </CardTitle>
        <CardDescription>
          Restoring brings back members, apps, data, API keys and schedules. The organization starts
          on the Free plan, so you'll need to choose a paid plan again. Some accounts may need
          reconnecting. Webhook events sent while it was deleted are lost.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {failed && (
          <div className="flex items-center justify-between gap-2 text-[13px] text-destructive">
            <span role="alert">Could not check for deleted organizations.</span>
            <Button variant="ghost" size="sm" onClick={retry}>
              Retry
            </Button>
          </div>
        )}
        {listed && (
          <ul className="divide-y rounded-[6px] border" aria-label="Deleted organizations">
            {organizations.map((organization) => (
              <Held key={organization.deletion} organization={organization} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
