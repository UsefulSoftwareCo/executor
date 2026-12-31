import { hydrateRoot } from "react-dom/client";
import { EarlyPressesPage } from "./early-presses-page.tsx";

const asked = new URLSearchParams(location.search);
const person = (which: "first" | "then") => ({
  id: asked.get(which === "then" ? "clientId" : "firstId") ?? "",
  name: asked.get(`${which}Name`) ?? "",
});
const text = "A part of the page";
const sibling =
  asked.get("sibling") === "late"
    ? new Promise<string>((resolve) => {
        addEventListener("sibling-arrives", () => resolve(text));
      })
    : Promise.resolve(text);
hydrateRoot(
  document,
  <EarlyPressesPage
    hold={asked.get("hold") === "yes"}
    first={person("first")}
    data={Promise.resolve(person("then"))}
    sibling={sibling}
  />,
);
