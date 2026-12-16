import vm from "node:vm";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appFailureSource } from "../src/implementation/browser-scripts.gen.ts";
import declarations from "./app-failure.verifies.ts";

class FakeScriptElement {
  readonly src: string;
  constructor(src: string) {
    this.src = src;
  }
}

class FakeErrorEvent {
  readonly filename = "";
  readonly lineno = 0;
  readonly colno = 0;
  readonly message = "";
  readonly error = null;
}

interface FakeNode {
  tag: string;
  open?: boolean;
  textContent: string;
  value: string;
  readOnly: boolean;
  rows: number;
  cols: number;
  type: string;
  id: string;
  children: FakeNode[];
  attrs: Record<string, string>;
  append: (...nodes: FakeNode[]) => void;
  setAttribute: (name: string, value: string) => void;
  addEventListener: () => void;
  attachShadow: () => FakeNode;
  showModal: () => void;
  close: () => void;
  remove: () => void;
}

const makeNode = (tag: string, opened: FakeNode[]): FakeNode => ({
  tag,
  textContent: "",
  value: "",
  readOnly: false,
  rows: 0,
  cols: 0,
  type: "",
  id: "",
  children: [],
  attrs: {},
  append(...nodes) {
    this.children.push(...nodes);
  },
  setAttribute(name, value) {
    this.attrs[name] = value;
  },
  addEventListener() {},
  attachShadow() {
    return makeNode("shadow", opened);
  },
  showModal() {
    this.open = true;
    opened.push(this);
  },
  close() {
    this.open = false;
  },
  remove() {},
});

const runBootstrap = () => {
  const listeners = new Map<
    string,
    Array<(event: { readonly target: FakeScriptElement }) => void>
  >();
  const opened: FakeNode[] = [];
  const traces: Array<{ url: string; body: string }> = [];
  const documentElement = makeNode("html", opened);
  const sandbox = {
    URL,
    Date,
    Map,
    Set,
    Array,
    Number,
    String,
    Uint8Array,
    Error,
    JSON,
    HTMLScriptElement: FakeScriptElement,
    ErrorEvent: FakeErrorEvent,
    location: { origin: "https://demo.example.com", reload() {} },
    crypto: globalThis.crypto,
    document: {
      readyState: "complete",
      documentElement,
      createElement: (tag: string) => makeNode(tag, opened),
      addEventListener() {},
    },
    window: {
      addEventListener(
        type: string,
        listener: (event: { readonly target: FakeScriptElement }) => void,
      ) {
        const list = listeners.get(type);
        if (list === undefined) listeners.set(type, [listener]);
        else list.push(listener);
      },
    },
    fetch: (url: string, init?: { body?: string }) => {
      traces.push({ url, body: init?.body ?? "" });
      return Promise.resolve({ ok: true });
    },
  };
  vm.runInNewContext(appFailureSource, sandbox);
  const dispatchScriptError = (src: string) => {
    for (const listener of listeners.get("error") ?? []) {
      listener({ target: new FakeScriptElement(src) });
    }
  };
  return { dispatchScriptError, opened, traces };
};

const segment = Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u));

tests(declarations, {
  "ignores-external-scripts": property(
    {
      host: segment,
      deployment: segment,
      bundle: segment,
    },
    ({ host, deployment, bundle }) =>
      Effect.sync(() => {
        const { dispatchScriptError, opened, traces } = runBootstrap();
        dispatchScriptError(`https://${host}.analytics.example.net/beacon.min.js`);
        dispatchScriptError(
          `https://${host}.example.net/_executor/assets/${deployment}/${bundle}.js`,
        );
        dispatchScriptError(`https://demo.example.com/${bundle}.js`);
        dispatchScriptError(
          `https://demo.example.com/_executor/assets/${deployment}/${bundle}.css`,
        );
        dispatchScriptError("");
        expect(opened).toHaveLength(0);
        expect(traces).toHaveLength(0);

        const assetPath = `/_executor/assets/${deployment}/${bundle}.js`;
        dispatchScriptError(`https://demo.example.com${assetPath}`);
        expect(opened).toHaveLength(1);
        expect(traces).toHaveLength(1);
        expect(traces[0]?.url).toBe("/_executor/api/telemetry/traces");
        expect(traces[0]?.body).toContain(assetPath);
      }),
    { runs: 25 },
  ),
});
