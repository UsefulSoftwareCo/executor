import type { Feature } from "../../contracts/feature.ts";
import { hosted, ipc, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.installed-apps",
  title: "Install as app",
  summary:
    "Install an app that has its own page as a desktop app, with its own window, dock or taskbar entry and optional menu-bar item.",
  reaches: [
    reach(
      "desktop",
      ["An app", "Install as app"],
      [ipc("executor-host:call"), ipc("executor-host:installed")],
    ),
    reach(
      "desktop",
      ["The installed app's menu", "Open, Reload, Remove from menu bar, Quit, Remove…"],
      [ipc("executor-app:hello"), ipc("executor-app:call")],
    ),
    reach("desktop", ["Open an install link from a dashboard in the browser"]),
    reach("local-web", ["An app", "Install as app", "Open in Executor"], [route("/apps/$appId")]),
    ...hosted(["An app", "Install as app", "Open in Executor"], [orgRoute("/apps/$appId")]),
  ],
  behaviors: [
    {
      id: "install-in-desktop",
      outcome: "works",
      observed:
        "In the desktop app, Install as app installs the app, and the app page then offers Open app and Uninstall.",
      proof:
        "The app opens in its own window and has its own dock or taskbar entry, and on macOS it also opens from Finder.",
    },
    {
      id: "install-from-browser",
      outcome: "works",
      observed:
        "In a browser, Install as app offers the desktop download, or Open in Executor, which installs it in the desktop app.",
      proof: "The desktop app lists the app as installed and opens it.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "desktop"],
    },
    {
      id: "other-platforms-over-dialog",
      outcome: "works",
      observed:
        "On Mac and Windows, Other platforms opens a menu over the Install as app dialog without making the dialog scroll.",
      proof: "Both other downloads are fully visible and each opens that platform's download.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "choose-account-for-link",
      outcome: "works",
      observed:
        "An install link for a team with several accounts on this computer asks which email to use.",
      proof:
        "Choosing an account installs or opens the app only for that person. Cancelling opens nothing.",
      surfaces: ["desktop"],
    },
    {
      id: "link-needs-sign-in",
      outcome: "works",
      observed:
        "An install link for a server the desktop app is not signed in to says to sign in and it opens as an app here.",
      proof: "After signing in, the app is installed.",
      surfaces: ["desktop"],
    },
    {
      id: "bad-link-refused",
      outcome: "refuses",
      observed:
        "A link that is not an install link from an Executor dashboard says Executor can't use this link.",
      proof: "Nothing is installed.",
      surfaces: ["desktop"],
    },
    {
      id: "not-available",
      outcome: "refuses",
      observed:
        "On a computer the app cannot be installed on, the page says Not available on this computer.",
      proof: "No install is offered.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "uninstall",
      outcome: "works",
      observed: "Uninstall, or Remove… in the app's menu, removes the installed app.",
      proof:
        "Its window, dock entry and menu-bar item are gone, and the app itself still exists in Executor.",
      surfaces: ["desktop"],
    },
  ],
};
