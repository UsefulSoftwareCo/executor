import { AsyncResult } from "effect/reactivity";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { CustomAppInput, ImportUrl } from "@executor-js/catalog/contracts";
import type { DeployedApp } from "@executor-js/sdk";
import { Exit, Option, Schema } from "effect";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import type { MutationProps } from "../../contracts/dashboard.ts";
import { Button } from "../components/button.tsx";
import { Checkbox } from "../components/checkbox.tsx";
import { Input } from "../components/input.tsx";
import { useSettled } from "../hooks/settle.ts";

export function CustomAppForm<E>({
  mutation,
  Failure,
  onInstalled,
}: MutationProps<CustomAppInput, DeployedApp, E> & {
  readonly onInstalled: (app: DeployedApp) => void | Promise<void>;
}) {
  const result = useAtomValue(mutation);
  const add = useSettled(useAtomSet(mutation, { mode: "promiseExit" }));
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [requireOAuth, setRequireOAuth] = useState(false);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <form
      className="setup-form custom-app-form max-w-145 flex flex-col gap-5.75 max-[740px]:gap-5.25"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        setError(undefined);
        if (!Schema.is(ImportUrl)(url.trim())) {
          setError("Use an HTTP or HTTPS URL without credentials, query parameters, or fragments.");
          return;
        }
        const input = Schema.decodeUnknownOption(CustomAppInput)({
          kind: "mcp",
          name: name.trim(),
          url: url.trim(),
          requireOAuth,
        });
        if (Option.isNone(input)) {
          setError("Check the app name and server URL, then try again.");
          return;
        }
        setPending(true);
        setSubmitted(true);
        void add(input.value).then((exit) => {
          setPending(false);
          if (Exit.isSuccess(exit) && mounted.current) void onInstalled(exit.value);
        });
      }}
    >
      <fieldset disabled={pending} className="custom-app-fields flex flex-col gap-5.75 min-w-0">
        <label className="field-label flex flex-col gap-2.25 text-[13px] font-medium">
          App name
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="My app"
            required
            maxLength={120}
          />
        </label>
        <label className="field-label flex flex-col gap-2.25 text-[13px] font-medium">
          MCP server URL
          <Input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/mcp"
            required
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2.25 text-[13px] font-medium">
            <Checkbox
              checked={requireOAuth}
              onCheckedChange={(value) => setRequireOAuth(value === true)}
              aria-describedby="mcp-import-oauth-hint"
            />
            Require OAuth sign-in
          </label>
          <span
            id="mcp-import-oauth-hint"
            className="field-hint text-muted-foreground text-[12px] font-normal leading-[1.5]"
          >
            Choose this if the server lists tools without signing in but needs an account to use
            them.
          </span>
        </div>
      </fieldset>
      {error && (
        <p className="custom-app-error text-destructive text-[13px] leading-[1.5]" role="alert">
          {error}
        </p>
      )}
      {submitted && AsyncResult.isFailure(result) && <Failure cause={result.cause} />}
      <div className="form-actions flex items-center gap-5 pt-1 text-[13px] max-[480px]:[&_>_button]:basis-full">
        <Button disabled={pending} type="submit">
          <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden size={14} />
          {pending ? "Checking server…" : "Add app"}
        </Button>
      </div>
    </form>
  );
}
