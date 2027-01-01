import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@executor-js/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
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
import { useOrganization } from "@executor-js/hosted-web/organization";
import type { OrganizationRemoved } from "@executor-js/hosted-server";
import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { organizationsAtom } from "@executor-js/hosted-web/contracts/organization";
import { sessionAtom } from "@executor-js/hosted-web/contracts/auth";
import { forgetOrganization } from "@executor-js/hosted-web/last-organization";
import {
  deleteOrganizationAtom,
  organizationRemovalError,
  organizationRemovalPreviewAtom,
} from "../../contracts/organization-removal.ts";
import { useSettled } from "@executor-js/ui/hooks/settle";

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
const removalDescription = "Everything this organization owns is deleted with it.";

function RemovalCounts({ organization }: { readonly organization: OrganizationId }) {
  const preview = usePreview(organization);
  return preview === undefined
    ? removalDescription
    : `${count(preview.apps, "app")} and ${count(preview.accounts, "account")}, with their saved credentials, are deleted with it.`;
}

const usePreview = (organization: OrganizationId) =>
  Option.getOrUndefined(
    AsyncResult.value(useAtomValue(organizationRemovalPreviewAtom(organization))),
  );

function Reversible({ organization }: { readonly organization: OrganizationId }) {
  const preview = usePreview(organization);
  if (preview === undefined) return "You see what deleting it does before you confirm.";
  return preview.restorableDays === undefined
    ? "This cannot be undone."
    : `You can restore it for ${count(preview.restorableDays, "day")}.`;
}

function Consequences({ preview }: { readonly preview: OrganizationRemoved | undefined }) {
  if (preview === undefined) return "Checking what deleting it does.";
  const { restorableDays, webhooks = 0 } = preview;
  return restorableDays === undefined ? (
    <>
      Its apps, accounts, saved credentials, versions and MCP connections are deleted permanently.
      Members lose access immediately. Any paid subscription is cancelled.
      {webhooks > 0 &&
        ` It has ${count(webhooks, "webhook")}. Executor can't remove webhooks that were added by hand, so they may still exist at the outside service. Remove them there.`}
    </>
  ) : (
    <>
      Everyone loses access now, and its apps, agents, schedules and webhooks stop. Any paid plan is
      cancelled now, with no refund or credit. An owner can restore the organization for{" "}
      {count(restorableDays, "day")} from their profile. After that, everything it owns is erased
      for good. Webhook events sent while it is deleted are lost.
    </>
  );
}

function Confirm({ close }: { readonly close: () => void }) {
  const organization = useOrganization();
  const navigate = useNavigate();
  const previewAtom = organizationRemovalPreviewAtom(organization.organization);
  const checked = useAtomValue(previewAtom);
  const retry = useAtomRefresh(previewAtom);
  const failed = AsyncResult.isFailure(checked);
  const preview = AsyncResult.isSuccess(checked) ? checked.value : undefined;
  const days = preview?.restorableDays;
  const removal = deleteOrganizationAtom(organization.organization);
  const remove = useSettled(useAtomSet(removal, { mode: "promiseExit" }));
  const { waiting } = useAtomValue(removal);
  const organizations = useAtomValue(organizationsAtom);
  const session = useAtomValue(sessionAtom);
  const [typed, setTyped] = useState<{ readonly url: string; readonly days: number | undefined }>();
  const [error, setError] = useState<string>();
  const remaining = Option.getOrUndefined(AsyncResult.value(organizations))?.filter(
    (entry) => entry.id !== organization.organization,
  );
  const userId = Option.getOrUndefined(AsyncResult.value(session))?.user.id;
  const termsChanged = preview !== undefined && typed !== undefined && typed.days !== days;
  if (termsChanged) setTyped(undefined);
  const confirmation = preview === undefined || termsChanged ? "" : (typed?.url ?? "");
  const confirmed = confirmation === organization.slug;
  return (
    <>
      <DialogTitle>Delete {organization.name}?</DialogTitle>
      <DialogDescription aria-live="polite">
        {failed ? (
          "Could not check what deleting it does, so it can't be deleted yet."
        ) : (
          <Consequences preview={preview} />
        )}
      </DialogDescription>
      {failed && (
        <Button variant="outline" size="sm" className="self-start" onClick={retry}>
          Retry
        </Button>
      )}
      <label className="flex flex-col gap-2 text-[13px]">
        <span>
          Type <span className="font-mono">{organization.slug}</span> to confirm.
        </span>
        <Input
          aria-label="Confirm organization URL"
          value={confirmation}
          onChange={(event) => {
            setTyped({ url: event.target.value, days });
            setError(undefined);
          }}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={waiting || preview === undefined}
        />
      </label>
      {error && (
        <p className="auth-error text-destructive text-[13px]" role="alert">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" disabled={waiting} onClick={close}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          loading={waiting}
          disabled={!confirmed}
          onClick={async () => {
            if (waiting || !confirmed) return;
            setError(undefined);
            const result = await remove({ restorable: days !== undefined });
            if (Exit.isFailure(result)) {
              setError(organizationRemovalError(result.cause));
              return;
            }
            if (userId !== undefined) forgetOrganization(userId, organization.organization);
            close();
            const next = remaining?.[0];
            await navigate(
              next === undefined
                ? { to: "/", replace: true }
                : {
                    to: "/org/$organizationSlug/apps",
                    params: { organizationSlug: next.slug },
                    replace: true,
                  },
            );
          }}
        >
          Delete organization
        </Button>
      </DialogFooter>
    </>
  );
}

export function DeleteOrganization() {
  const organization = useOrganization();
  const { waiting } = useAtomValue(deleteOrganizationAtom(organization.organization));
  const [open, setOpen] = useState(false);
  const owner = organization.role === "owner";
  return (
    <Card className="gap-0 border-destructive/40 py-0">
      <CardHeader className="gap-1.5 px-4 pt-4 pb-3">
        <CardTitle>
          <h2>Delete organization</h2>
        </CardTitle>
        <CardDescription>
          {owner ? <RemovalCounts organization={organization.organization} /> : removalDescription}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <Button
          variant="destructive"
          disabledReason={
            owner ? undefined : "Only an organization owner can delete the organization."
          }
          onClick={() => setOpen(true)}
        >
          Delete organization
        </Button>
      </CardContent>
      <CardFooter className="border-t bg-muted/30 px-4 py-3 text-[11px] text-muted-foreground">
        <p>
          {owner ? (
            <Reversible organization={organization.organization} />
          ) : (
            "This cannot be undone."
          )}
        </p>
      </CardFooter>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !waiting) setOpen(false);
        }}
      >
        <DialogContent>
          <Confirm close={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </Card>
  );
}
