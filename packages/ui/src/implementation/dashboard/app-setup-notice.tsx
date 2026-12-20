import { Alert } from "../components/alert.tsx";

export function AppSetupNotice({
  message,
  settings,
}: {
  readonly message: string;
  readonly settings: readonly string[];
}) {
  return (
    <Alert className="app-setup-notice mb-4 flex flex-wrap items-center justify-between gap-4 p-6">
      <div>
        <h3 className="text-sm font-medium">This app is waiting for setup</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {settings.length === 0
            ? message
            : `It needs a value for ${settings.join(", ")} before it can start.`}
        </p>
      </div>
    </Alert>
  );
}
