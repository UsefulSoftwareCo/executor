import type { Feature } from "../../contracts/feature.ts";
import { hosted, ipc, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.app-permissions",
  title: "Permissions",
  summary:
    "Choose what an installed app may do on this computer: menu-bar item, keyboard shortcuts, staying above other windows, starting at login, microphone, camera, system audio, clipboard and notifications.",
  reaches: [
    reach(
      "desktop",
      ["The installed app's menu", "Permissions"],
      [
        ipc("executor-app:shortcut"),
        ipc("executor-app:notification"),
        ipc("executor-app:window-event"),
      ],
    ),
    reach(
      "local-web",
      ["In the desktop app", "An app", "Desktop", "A permission"],
      [route("/apps/$appId")],
    ),
    ...hosted(
      ["In the desktop app", "An app", "Desktop", "A permission"],
      [orgRoute("/apps/$appId")],
    ),
  ],
  behaviors: [
    {
      id: "grant-and-deny",
      outcome: "works",
      observed: "Turning a permission on lets the app use it; turning it off stops it.",
      proof: "A menu-bar item, shortcut or notification appears only while its permission is on.",
    },
    {
      id: "shortcuts-in-use",
      outcome: "works",
      observed:
        "The Permissions menu lists the keyboard shortcuts the app has registered under Shortcuts in use.",
      proof: "Pressing a listed shortcut triggers the app.",
      surfaces: ["desktop"],
    },
    {
      id: "start-at-login",
      outcome: "works",
      observed: "With Start at login on, the app opens when you sign in to the computer.",
      proof:
        "After signing in to the computer again, the app's window or menu-bar item is present.",
    },
    {
      id: "system-permission-needed",
      outcome: "refuses",
      observed:
        "When the operating system blocks a permission such as the microphone, Executor offers Open System Settings.",
      proof: "The app cannot use the device until it is allowed there.",
      surfaces: ["desktop"],
    },
    {
      id: "system-audio-needs-permission",
      outcome: "refuses",
      observed:
        "A request from an app to capture system audio is refused unless its System audio permission is on.",
      proof: "The app receives no audio while the permission is off.",
      surfaces: ["desktop"],
    },
  ],
};
