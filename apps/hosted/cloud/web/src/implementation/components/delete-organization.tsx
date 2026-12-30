import { useAtomSet, useAtomValue } from "@effect/atom-react";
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
  const preview = useAtomValue(organizationRemovalPreviewAtom(organization));
  const held = Option.getOrUndefined(AsyncResult.value(preview));
  return held === undefined
    ? removalDescription
    : `${count(held.apps, "app")} and ${count(held.accounts, "account")}, with their saved credentials, are deleted with it.`;
}

function RemainingWebhooks({ organization }: { readonly organization: OrganizationId }) {
  const preview = useAtomValue(organizationRemovalPreviewAtom(organization));
  const webhooks = Option.getOrUndefined(AsyncResult.value(preview))?.webhooks ?? 0;
  return webhooks === 0
    ? null
    : ` It has ${count(webhooks, "webhook")}. Executor can't remove webhooks that were added by hand, so they may still exist at the outside service. Remove them there.`;
}

export function DeleteOrganization() {
  const organization = useOrganization();
  const navigate = useNavigate();
  const remove = useSettled(
    useAtomSet(deleteOrganizationAtom(organization.organization), {
      mode: "promiseExit",
    }),
  );
  const state = useAtomValue(deleteOrganizationAtom(organization.organization));
  const organizations = useAtomValue(organizationsAtom);
  const session = useAtomValue(sessionAtom);
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const remaining = Option.getOrUndefined(AsyncResult.value(organizations))?.filter(
    (entry) => entry.id !== organization.organization,
  );
  const userId = Option.getOrUndefined(AsyncResult.value(session))?.user.id;
  const close = () => {
    setOpen(false);
    setConfirmation("");
    setError(undefined);
  };
  const disabledReason =
    organization.role === "owner"
      ? undefined
      : "Only an organization owner can delete the organization.";
  return (
    <Card className="gap-0 border-destructive/40 py-0">
      <CardHeader className="gap-1.5 px-4 pt-4 pb-3">
        <CardTitle>
          <h2>Delete organization</h2>
        </CardTitle>
        <CardDescription>
          {organization.role === "owner" ? (
            <RemovalCounts organization={organization.organization} />
          ) : (
            removalDescription
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <Button variant="destructive" disabledReason={disabledReason} onClick={() => setOpen(true)}>
          Delete organization
        </Button>
      </CardContent>
      <CardFooter className="border-t bg-muted/30 px-4 py-3 text-[11px] text-muted-foreground">
        <p>This cannot be undone.</p>
      </CardFooter>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !state.waiting) close();
        }}
      >
        <DialogContent>
          <DialogTitle>Delete {organization.name}?</DialogTitle>
          <DialogDescription>
            Its apps, accounts, saved credentials, versions and MCP connections are deleted
            permanently. Members lose access immediately. Any paid subscription is cancelled.
            <RemainingWebhooks organization={organization.organization} />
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
              disabled={state.waiting}
            />
          </label>
          {error && (
            <p className="auth-error text-destructive text-[13px]" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={state.waiting} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={state.waiting}
              disabled={confirmation !== organization.slug}
              onClick={async () => {
                if (state.waiting || confirmation !== organization.slug) return;
                setError(undefined);
                const result = await remove();
                if (Exit.isFailure(result)) {
                  setError(organizationRemovalError(result.cause));
                  return;
                }
                if (userId !== undefined) forgetOrganization(userId, organization.organization);
                setOpen(false);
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
        </DialogContent>
      </Dialog>
    </Card>
  );
}
