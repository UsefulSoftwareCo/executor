import { hostFetch } from "@executor-js/apps-host/worker/entry";

export {
  AppDatabase,
  AppHost,
  AppOutbound,
  AppTail,
  Capabilities,
} from "@executor-js/apps-host/worker/entry";

export default hostFetch(undefined);
