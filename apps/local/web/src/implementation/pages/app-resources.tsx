import {
  AppResources as SharedPage,
  type AppResourcesProps,
} from "@executor-js/ui/dashboard/app-resources";
import { resources } from "../../contracts/resources.ts";
import { Failure } from "../components/common.tsx";

export function AppResources({ app, view }: AppResourcesProps) {
  return (
    <SharedPage
      app={app}
      view={view}
      resources={resources}
      target={{ app: app.id }}
      setupHref={(id) => `/webhooks/${app.id}/${id}`}
      Failure={Failure}
    />
  );
}
