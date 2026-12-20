import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useOrganizationRoute } from "@executor-js/hosted-web/organization";
import { appError, type HostedError } from "@executor-js/hosted-web/contracts/errors";
import type { PublisherIdentityView } from "@executor-js/app-atproto/contracts";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import { Button } from "@executor-js/ui/components/button";
import { Input } from "@executor-js/ui/components/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@executor-js/ui/components/card";
import { CopyButton } from "@executor-js/ui/dashboard/code";
import { useSettled } from "@executor-js/ui/hooks/settle";
import { Cause, Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import {
  claimPublisherDomainAtom,
  publisherAtom,
  removePublisherDomainAtom,
} from "../../contracts/publisher.ts";

const placeholderDomain = "<your-domain>";
const verificationUrl = (domain: string) => `https://${domain}/.well-known/atproto-did`;

export function PublishingIdentitySettings() {
  const organization = useOrganizationRoute();
  if (organization.role === undefined) return null;
  return (
    <PublishingIdentity
      key={organization.organization}
      organization={organization.organization}
      slug={organization.slug}
      administrator={organization.role === "owner" || organization.role === "admin"}
    />
  );
}

function PublishingIdentity({
  organization,
  slug,
  administrator,
}: {
  readonly organization: OrganizationReference;
  readonly slug: string;
  readonly administrator: boolean;
}) {
  const query = useAtomValue(publisherAtom(organization));
  const refresh = useAtomRefresh(publisherAtom(organization));
  const publisher = Option.getOrUndefined(AsyncResult.value(query));
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="gap-1.5 px-4 pt-4 pb-3">
        <CardTitle>
          <h2>Publishing identity</h2>
        </CardTitle>
        <CardDescription>
          Signed package versions are published under this permanent DID. Verify a domain you
          control to publish them as @your-domain/name.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {publisher === undefined && !AsyncResult.isFailure(query) && (
          <div
            className="h-40 animate-pulse rounded-md bg-muted"
            aria-label="Loading publishing identity"
          />
        )}
        {publisher === undefined && AsyncResult.isFailure(query) && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <p>Unable to load the publishing identity.</p>
            <Button variant="outline" onClick={refresh}>
              Try again
            </Button>
          </div>
        )}
        {publisher !== undefined && (
          <Identity
            organization={organization}
            slug={slug}
            publisher={publisher}
            administrator={administrator}
          />
        )}
      </CardContent>
    </Card>
  );
}

function Identity({
  organization,
  slug,
  publisher,
  administrator,
}: {
  readonly organization: OrganizationReference;
  readonly slug: string;
  readonly publisher: PublisherIdentityView;
  readonly administrator: boolean;
}) {
  const [domain, setDomain] = useState("");
  const typed = domain.trim().toLowerCase().replace(/\.$/u, "");
  const target = publisher.customHandle ?? (typed === "" ? placeholderDomain : typed);
  return (
    <div className="flex flex-col gap-4 text-sm">
      <CopyValue label="Publisher DID" value={publisher.did} />
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">Package scopes</span>
        <ul className="flex flex-wrap gap-2" aria-label="Package scopes">
          {publisher.handles.map((handle) => (
            <li
              key={handle}
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs"
            >
              @{handle}
              {handle === publisher.customHandle && (
                <span className="font-sans text-muted-foreground">Verified domain</span>
              )}
            </li>
          ))}
        </ul>
      </div>
      {publisher.customHandle === null ? (
        <ClaimDomain
          organization={organization}
          publisher={publisher}
          administrator={administrator}
          domain={domain}
          target={target}
          onDomain={setDomain}
        />
      ) : (
        <ClaimedDomain
          organization={organization}
          domain={publisher.customHandle}
          administrator={administrator}
        />
      )}
      <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
        <p>
          Let your coding agent set this up: the prompt has this DID and the steps to serve it at{" "}
          <span className="font-mono text-xs">{verificationUrl(target)}</span>, claim the domain and
          publish signed versions with the Executor CLI.
        </p>
        <div className="relative self-start">
          <CopyButton
            inline
            variant="default"
            size="sm"
            text="Copy prompt for your agent"
            label="Copy prompt for your agent"
            code={agentPrompt({ publisher, domain: target, slug })}
          />
        </div>
      </div>
    </div>
  );
}

function ClaimDomain({
  organization,
  publisher,
  administrator,
  domain,
  target,
  onDomain,
}: {
  readonly organization: OrganizationReference;
  readonly publisher: PublisherIdentityView;
  readonly administrator: boolean;
  readonly domain: string;
  readonly target: string;
  readonly onDomain: (domain: string) => void;
}) {
  const claim = useSettled(
    useAtomSet(claimPublisherDomainAtom(organization), { mode: "promiseExit" }),
  );
  const claiming = useAtomValue(claimPublisherDomainAtom(organization)).waiting;
  const [error, setError] = useState<string>();
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setError(undefined);
        const result = await claim(target);
        if (Exit.isFailure(result)) setError(claimFailure(result.cause, target, publisher.did));
      }}
    >
      <label className="flex max-w-md flex-col gap-1.5">
        Custom domain
        <Input
          name="domain"
          placeholder="example.com or apps.example.com"
          autoComplete="off"
          spellCheck={false}
          value={domain}
          disabled={claiming || !administrator}
          onChange={(event) => onDomain(event.target.value)}
        />
      </label>
      <p className="text-muted-foreground">
        Serve this DID as plain text at{" "}
        <span className="font-mono text-xs text-foreground">{verificationUrl(target)}</span>, then
        verify. If that address already serves another DID, such as a Bluesky handle, use a
        subdomain like apps.{target === placeholderDomain ? "example.com" : target}.
      </p>
      <CopyValue label="File contents (text/plain)" value={publisher.did} />
      {administrator ? (
        <Button
          variant="outline"
          className="self-start"
          loading={claiming}
          disabled={claiming || target === placeholderDomain}
        >
          Verify domain
        </Button>
      ) : (
        <p className="text-muted-foreground">Ask an organization admin to verify a domain.</p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function ClaimedDomain({
  organization,
  domain,
  administrator,
}: {
  readonly organization: OrganizationReference;
  readonly domain: string;
  readonly administrator: boolean;
}) {
  const remove = useSettled(
    useAtomSet(removePublisherDomainAtom(organization), { mode: "promiseExit" }),
  );
  const removing = useAtomValue(removePublisherDomainAtom(organization)).waiting;
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">
        Packages can publish as @{domain}/name while{" "}
        <span className="font-mono text-xs text-foreground">{verificationUrl(domain)}</span> serves
        this DID. Versions already published stay pinned to the DID if it stops.
      </p>
      {administrator &&
        (confirming ? (
          <div className="flex flex-col gap-2">
            <p>Remove {domain}? Nothing new can publish under it.</p>
            <div className="flex gap-2">
              <Button
                variant="destructive"
                loading={removing}
                disabled={removing}
                onClick={async () => {
                  setError(undefined);
                  const result = await remove();
                  if (Exit.isFailure(result)) setError(appError(result.cause));
                  else setConfirming(false);
                }}
              >
                Remove domain
              </Button>
              <Button variant="ghost" disabled={removing} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="ghost"
            className="self-start text-destructive"
            onClick={() => setConfirming(true)}
          >
            Remove domain
          </Button>
        ))}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function CopyValue({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          readOnly
          value={value}
          onFocus={(event) => event.target.select()}
          className="font-mono text-xs text-foreground"
        />
        <CopyButton inline code={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </label>
  );
}

const claimFailure = (cause: Cause.Cause<HostedError>, domain: string, did: string) => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  if (error?._tag !== "PackageRegistryError") return appError(cause);
  if (error.reason === "handle-mismatch")
    return error.actualDid === undefined
      ? `${verificationUrl(domain)} does not serve ${did} yet. Publish it there as plain text, then verify again.`
      : `${domain} already serves another ATProto DID, ${error.actualDid}, for example a Bluesky handle. Use a subdomain such as apps.${domain}, or replace that file only if the account should stop using ${domain}.`;
  if (error.reason === "network")
    return `Executor could not reach ${verificationUrl(domain)}. Check that the domain is live over HTTPS, then verify again.`;
  return error.message;
};

const agentPrompt = (input: {
  readonly publisher: PublisherIdentityView;
  readonly domain: string;
  readonly slug: string;
}) => {
  const { publisher, domain, slug } = input;
  const url = verificationUrl(domain);
  return [
    `Set up a custom publishing domain for my Executor organization (${slug}) so its apps publish as signed ATProto package versions named @${domain}/<name>.`,
    "",
    `Publisher DID: ${publisher.did}`,
    `Domain: ${domain}`,
    `Current package scope: @${publisher.defaultHandle}`,
    ...(domain === placeholderDomain
      ? ["", `Ask me which domain to use, and use it wherever ${placeholderDomain} appears.`]
      : []),
    "",
    `1. Check what the domain serves now: curl -s ${url}`,
    `   If it already prints a different DID, such as a Bluesky did:plc:..., ${domain} is already an ATProto handle. Do not overwrite it without asking me; recommend a subdomain such as apps.${domain} instead and use that.`,
    `2. In the project that deploys ${domain}, add a static file at /.well-known/atproto-did whose entire body is exactly:`,
    `   ${publisher.did}`,
    "   Serve it over HTTPS with HTTP 200 and Content-Type text/plain, not an HTML page, a single-page-app fallback or a redirect. Deploy it, then confirm the curl above prints exactly that DID.",
    `3. Sign in with executor login if needed, choosing the ${slug} organization, then claim the domain: executor apps publisher claim --domain ${domain}`,
    "   If it is refused, follow the recovery it prints. executor apps publisher shows the DID and verified handles.",
    `4. To publish an app, set its package.json "name" to "@${domain}/<package-name>" and "version" to a semantic version such as 1.0.0, commit it, then run: executor apps publish-version --app <app-id> --commit <full-commit-sha>`,
    "   executor apps list prints app ids and executor apps history --app <app-id> prints commits. Publish a new version for every change; versions are immutable.",
    "",
    `Keep /.well-known/atproto-did deployed: names under ${domain} resolve only while it serves this DID.`,
  ].join("\n");
};
