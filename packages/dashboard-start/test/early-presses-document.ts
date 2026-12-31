import { JSDOM } from "jsdom";
import { openerReady } from "@executor-js/ui/contracts/opener";
import { holdEarlyPresses } from "../src/implementation/early-presses.ts";

const button = 'type="button"';
export const controls = {
  menu: { attributes: `${button} aria-haspopup="menu" data-opens="7"`, on: "pointerdown" },
  dialog: { attributes: `${button} aria-haspopup="dialog" data-opens="7"`, on: "click" },
  tab: { attributes: `${button} role="tab" data-opens="7"`, on: "mousedown" },
  "menu without an identity": { attributes: `${button} aria-haspopup="menu"`, on: "pointerdown" },
  "menu with an empty identity": {
    attributes: `${button} aria-haspopup="menu" data-opens=""`,
    on: "pointerdown",
  },
  action: { attributes: button, on: "click" },
  "action that says it opens nothing": {
    attributes: `${button} aria-haspopup="false"`,
    on: "click",
  },
  "unmarked dialog": { attributes: `${button} aria-haspopup="dialog"`, on: "click" },
  submit: { attributes: 'aria-haspopup="dialog" data-opens="7"', on: "click" },
} as const;
export type Control = keyof typeof controls;

export const strokes = [
  "Space",
  "Enter",
  "Shift",
  "Space repeats",
  "Enter repeats",
  "a frame",
] as const;
export type Stroke = (typeof strokes)[number];

const box = { left: 10, top: 10, right: 90, bottom: 30, width: 80, height: 20 };
const elsewhere = { ...box, top: 300, bottom: 320 };

export const openLoadingPage = (control: Control, script = holdEarlyPresses) => {
  const { attributes, on } = controls[control];
  const copy = (name: string) => `<button ${attributes}>${name}</button>`;
  let now = 0;
  let frames: Array<FrameRequestCallback> = [];
  const { window } = new JSDOM(
    `<!doctype html><html><head><script>${script}</script></head><body><main>${copy("Ada")}</main><p>text</p><input></body></html>`,
    {
      runScripts: "dangerously",
      url: "https://dashboard.test/org/one/apps",
      beforeParse: (created) => {
        Object.defineProperty(created.performance, "now", { value: () => now });
        created.requestAnimationFrame = (callback) => frames.push(callback);
      },
    },
  );
  const { document } = window;
  const main = document.querySelector("main")!;
  const places = new WeakMap<Element, typeof box>();
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    return { ...(places.get(this) ?? box), x: 0, y: 0, toJSON: () => null };
  };
  const first = () => main.querySelector("button")!;
  const fired: Array<string> = [];
  let drawnAs: string | undefined;
  let attached = false;
  const becomeAnothers = () => {
    first().dataset["opens"] = "8";
    Reflect.set(first(), openerReady, "8");
  };
  const open = (node: Element) => {
    fired.push(node.textContent);
    node.setAttribute(
      node.getAttribute("role") === "tab" ? "aria-selected" : "aria-expanded",
      "true",
    );
  };
  const send = (target: EventTarget, type: string, detail = 0) => {
    const options = { bubbles: true, cancelable: true, button: 0, detail };
    target.dispatchEvent(
      type.startsWith("pointer")
        ? new window.PointerEvent(type, { ...options, isPrimary: true, pointerType: "mouse" })
        : new window.MouseEvent(type, options),
    );
  };
  const becomeReady = () => {
    if (attached) return;
    attached = true;
    for (const node of main.querySelectorAll("button")) {
      const identity = drawnAs ?? node.dataset["opens"];
      if (identity !== undefined) Reflect.set(node, openerReady, identity);
      node.addEventListener(on, () => open(node));
      if (on === "mousedown")
        node.addEventListener("focusin", () => {
          if (node.getAttribute("aria-selected") !== "true") open(node);
        });
      if (on !== "click")
        node.addEventListener("keydown", (event) => {
          if (on === "pointerdown") event.preventDefault();
          open(node);
        });
    }
  };
  const wait = (ms: number) => {
    for (const end = now + ms; now < end;) {
      now += 16;
      const due = frames;
      frames = [];
      for (const frame of due) frame(now);
    }
  };
  const keydown = (target: EventTarget, key: string, repeat = false) =>
    target.dispatchEvent(
      new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, repeat }),
    );
  const keyup = (target: Element, key: string) =>
    target.dispatchEvent(new window.KeyboardEvent("keyup", { bubbles: true, key }));
  const release = (target: Element) => {
    keyup(target, " ");
    send(target, "click");
  };
  const pressing = {
    "ready before the release": becomeReady,
    "another's before the release": () => {
      becomeReady();
      becomeAnothers();
    },
    "another's and another key before the release": () => {
      becomeReady();
      becomeAnothers();
      keydown(document.body, "Shift");
    },
    "another's and scrolling before the release": () => {
      becomeReady();
      becomeAnothers();
      document.dispatchEvent(new window.Event("scroll"));
    },
    "another's while the key repeats": () => {
      becomeReady();
      becomeAnothers();
      keydown(first(), " ", true);
    },
    "held down for four seconds": () => {
      becomeReady();
      wait(4000);
    },
    "another key before the release": () => {
      keydown(document.body, "Shift");
    },
    "scrolling before the release": () => {
      document.dispatchEvent(new window.Event("scroll"));
    },
    "pressed twice, another key before the second release": () => {
      release(first());
      keydown(first(), " ");
      wait(16);
      keydown(document.body, "Shift");
    },
    "the key repeats": () => {
      keydown(first(), " ", true);
    },
    "Enter and another key before the release": () => {
      keydown(first(), "Enter");
      send(first(), "click");
      keyup(first(), "Enter");
      wait(16);
      keydown(document.body, "Shift");
    },
    "a tool's click before the release": () => {
      send(first(), "click");
      becomeReady();
      wait(100);
    },
    "another key, then ready before the release": () => {
      keydown(document.body, "Shift");
      becomeReady();
    },
    "held down for four seconds, not ready": () => {
      wait(4000);
    },
  };
  return {
    fired,
    reported: (): ReadonlyArray<{ readonly outcome: string }> =>
      Reflect.get(window, "executorEarlyPresses") ?? [],
    pressWithMouse: (beforeRelease = () => {}) => {
      const target = first();
      for (const type of ["pointerdown", "mousedown"]) send(target, type, 1);
      beforeRelease();
      for (const type of ["pointerup", "mouseup", "click"]) send(target, type, 1);
    },
    pressWithKeyboard: (beforeRelease = () => {}) => {
      const target = first();
      keydown(target, " ");
      beforeRelease();
      release(target);
    },
    pressing,
    type: (typed: ReadonlyArray<Stroke>) => {
      const target = first();
      const down = new Set<"Space" | "Enter" | "Shift">();
      const names = { Space: " ", Enter: "Enter", Shift: "Shift" } as const;
      let pressed: string | undefined;
      let whole = false;
      const start = (stroke: "Space" | "Enter" | "Shift", repeat: boolean) => {
        down.add(stroke);
        pressed = repeat ? undefined : stroke;
        whole = pressed === "Enter";
        keydown(target, names[stroke], repeat);
        if (stroke === "Enter") send(target, "click");
      };
      const end = (stroke: "Space" | "Enter" | "Shift") => {
        down.delete(stroke);
        if (stroke === "Space") {
          whole = pressed === "Space";
          release(target);
        } else keyup(target, names[stroke]);
      };
      for (const stroke of typed) {
        if (stroke === "a frame") wait(16);
        else if (stroke === "Space repeats" || stroke === "Enter repeats") {
          const repeated = stroke === "Space repeats" ? "Space" : "Enter";
          if (down.has(repeated)) start(repeated, true);
        } else if (down.has(stroke)) end(stroke);
        else start(stroke, false);
      }
      for (const stroke of down) end(stroke);
      return { endsWithAWholePress: whole };
    },
    after: {
      "another's as the focus arrives": () => {
        document.addEventListener("focus", becomeAnothers, { once: true, capture: true });
      },
      nothing: () => {},
      "same button again": () => {
        main.innerHTML = copy("Ada");
      },
      "another name": () => {
        main.innerHTML = copy("Bob");
      },
      "another place": () => {
        main.innerHTML = copy("Ada");
        places.set(first(), elsewhere);
      },
      "two alike": () => {
        main.innerHTML = copy("Ada") + copy("Ada");
      },
      "a twin beside it": () => first().after(first().cloneNode(true)),
      "another identity under the same name": () => {
        main.innerHTML = copy("Ada");
        first().dataset["opens"] = "8";
      },
      "the same button moved": () => {
        places.set(first(), elsewhere);
      },
      "the same button renamed": () => {
        first().textContent = "Bob";
      },
      "the same button submits": () => {
        first().type = "submit";
      },
      "the same button acts": () => {
        delete first().dataset["opens"];
      },
      "drawn as another identity by the browser": () => {
        drawnAs = "8";
      },
      "focus elsewhere": () => document.querySelector("input")!.focus(),
      "focus elsewhere and away again": () => {
        document.querySelector("input")!.focus();
        document.querySelector("input")!.blur();
      },
      gone: () => {
        main.innerHTML = "";
      },
      disabled: () => {
        first().disabled = true;
      },
      "another key": () => {
        keydown(document.body, "Tab");
      },
      "a press elsewhere": () => send(document.querySelector("p")!, "pointerdown", 1),
      scrolling: () => document.dispatchEvent(new window.Event("scroll")),
      "another organization": () => window.history.pushState(null, "", "/org/two/apps"),
    },
    becomeReady,
    wait,
    close: () => window.close(),
  };
};
type Page = ReturnType<typeof openLoadingPage>;
export type Change = keyof Page["after"];
export type WhilePressing = keyof Page["pressing"];
