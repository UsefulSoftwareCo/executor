import { openerReady } from "@executor-js/ui/contracts/opener";

export const holdEarlyPresses = `(() => {
const openers = 'button[type="button"][data-opens]:not([data-opens=""])';
const longest = 3000;
const attachedAs = (node) => node["${openerReady}"];
const ready = (node) => attachedAs(node) !== undefined;
const identityOf = (node) => node.getAttribute("data-opens");
const kindOf = (node) => node.getAttribute("role") === "tab" ? "tab" : node.getAttribute("aria-haspopup");
const nameOf = (node) => [node.getAttribute("aria-label"), node.textContent.trim()].join();
const covers = (node, [x, y]) => {
const box = node.getBoundingClientRect();
return box.width > 0 && box.height > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
};
const centreOf = (node) => {
const box = node.getBoundingClientRect();
return [box.left + box.width / 2, box.top + box.height / 2];
};
const off = (node) => node.disabled || node.getAttribute("aria-disabled") === "true" || node.hasAttribute("data-disabled");
const opened = (node) => node.getAttribute("aria-expanded") === "true" || node.getAttribute("aria-selected") === "true";
const openerOf = (event) => event.target instanceof Element ? event.target.closest(openers) : null;
const keyOf = (event) => event.code === "Space" ? " " : event.key;
const asPressed = (node) => ({ opener: node, identity: identityOf(node), kind: kindOf(node), name: nameOf(node), address: location.href });
const unchanged = (node, { identity, kind, name, address }) =>
node.matches(openers) && identityOf(node) === identity && kindOf(node) === kind && nameOf(node) === name && location.href === address;
const stillTheirs = (node, mine) => node.isConnected && !off(node) && unchanged(node, mine) && attachedAs(node) === mine.identity;
const keys = new Map();
let down = null, held = null, sending = null;
const forget = () => { down = held = null; };
const finish = (mine, outcome) => {
if (held === mine) held = null;
(window.executorEarlyPresses ??= []).push({ control: mine.kind, outcome, waited: performance.now() - mine.since });
dispatchEvent(new Event("executor:early-press"));
};
const start = (event, by, counts) => {
forget();
const opener = counts ? openerOf(event) : null;
if (opener !== null && !ready(opener)) down = { ...asPressed(opener), by, held: keyOf(event) === " ", since: performance.now() };
};
const send = (node, mine, act) => {
sending = () => stillTheirs(node, mine);
try { return act(node, mine); } finally { sending = null; }
};
const enter = (node, mine) => {
const key = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, key: "Enter", code: "Enter" });
if (!stillTheirs(node, mine)) return false;
if (!node.dispatchEvent(key)) return true;
if (!stillTheirs(node, mine)) return false;
node.click();
return true;
};
const press = (node, mine) => {
const [clientX, clientY] = mine.at;
const mouse = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, clientX, clientY };
const pointer = { ...mouse, detail: 0, pointerId: 1, isPrimary: true, pointerType: mine.pointerType };
return [
new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
new MouseEvent("mousedown", { ...mouse, buttons: 1 }),
new PointerEvent("pointerup", pointer),
new MouseEvent("mouseup", mouse),
new MouseEvent("click", mouse),
].every((event) => stillTheirs(node, mine) && (node.dispatchEvent(event), true));
};
const replay = () => {
const mine = held;
if (mine === null) return;
if (performance.now() - mine.since > longest) return finish(mine, "late");
if (location.href !== mine.address) return finish(mine, "changed");
const alike = [...document.querySelectorAll(openers)].filter((node) =>
kindOf(node) === mine.kind && nameOf(node) === mine.name && covers(node, mine.at));
if (alike.length === 0 && !mine.opener.isConnected) return requestAnimationFrame(replay);
const [node] = alike;
const same = alike.length === 1 && identityOf(node) === mine.identity;
const focus = document.activeElement;
const stayed = focus === null || [document.body, mine.focus, node].includes(focus);
if (!same || !stayed || off(node)) return finish(mine, "changed");
if (!ready(node)) return requestAnimationFrame(replay);
if (!stillTheirs(node, mine)) return finish(mine, "changed");
if (opened(node)) return finish(mine, "opened");
if (mine.keys && !mine.focused && focus !== node) {
mine.focused = true;
send(node, mine, () => node.focus({ preventScroll: true }));
return requestAnimationFrame(replay);
}
held = null;
const whole = send(node, mine, mine.keys ? enter : press);
requestAnimationFrame(() => finish(mine, !whole ? "changed" : opened(node) ? "opened" : "unopened"));
};
addEventListener("pointerdown", (event) => {
if (sending === null) start(event, "pointer", event.isPrimary && event.button === 0 && !event.ctrlKey && !event.metaKey);
}, true);
addEventListener("keydown", (event) => {
if (sending !== null) return;
const key = keyOf(event);
const activates = key === "Enter" || key === " ";
if (activates && !(event.repeat && keys.has(key))) keys.set(key, {});
start(event, "key", activates && !event.repeat);
}, true);
addEventListener("keyup", (event) => {
const key = keyOf(event);
const released = keys.get(key);
if (key === " " && down !== null) down.held = false;
if (released !== undefined) requestAnimationFrame(() => { if (keys.get(key) === released) keys.delete(key); });
}, true);
addEventListener("focusin", (event) => {
if (sending !== null) return sending() ? undefined : event.stopImmediatePropagation();
const opener = openerOf(event);
if (held !== null && (opener === null || !unchanged(opener, held))) held = null;
}, true);
addEventListener("click", (event) => {
if (sending !== null) return;
const by = event.detail === 0 ? "key" : "pointer";
const pressed = down !== null && down.by === by && !down.held ? down : null;
forget();
const opener = openerOf(event);
if (opener === null || off(opener) || event.ctrlKey || event.metaKey) return;
const byATool = pressed === null && by === "key" && keys.size === 0 && !ready(opener);
if (!byATool && (pressed === null || pressed.opener !== opener || !unchanged(opener, pressed))) return;
if (pressed !== null && performance.now() - pressed.since > longest) return;
if (ready(opener) && (kindOf(opener) === "dialog" || attachedAs(opener) !== identityOf(opener))) return;
event.preventDefault();
event.stopImmediatePropagation();
held = {
...(pressed ?? { ...asPressed(opener), since: performance.now() }),
at: centreOf(opener),
focus: document.activeElement,
keys: by === "key" || kindOf(opener) === "tab",
focused: false,
pointerType: event.pointerType || "mouse",
};
requestAnimationFrame(replay);
}, true);
for (const type of ["pointercancel", "wheel", "touchmove", "scroll", "popstate", "blur"])
addEventListener(type, (event) => {
if (sending !== null || (type === "blur" && event.target !== window)) return;
forget();
if (type === "blur") keys.clear();
}, { capture: true, passive: true });
})();`;
