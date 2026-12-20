import { runInNewContext } from "node:vm";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appFailureSource } from "../src/implementation/browser-scripts.gen.ts";
import { versionDocument } from "../src/implementation/ui-document.ts";
import declarations from "./app-failure.verifies.ts";

const origin = "https://demo.example.com";

class ScriptElement {
  readonly src: string;
  readonly declared: boolean;
  constructor(src: string, declared: boolean) {
    this.declared = declared;
    this.src = src;
  }
  hasAttribute(name: string) {
    return this.declared && name === "data-executor-app-script";
  }
}

const runBootstrap = () => {
  const dialogs: string[] = [];
  const traces: Array<{ url: string; body: string }> = [];
  const listeners: Array<(event: { target: ScriptElement }) => void> = [];

  class Element {
    readonly children: Element[] = [];
    textContent = "";
    open = false;
    append(...nodes: Element[]) {
      this.children.push(...nodes);
    }
    attachShadow() {
      return new Element();
    }
    showModal() {
      this.open = true;
      dialogs.push(this.children.map((child) => child.textContent).join(" "));
    }
    setAttribute() {}
    addEventListener() {}
  }

  runInNewContext(appFailureSource, {
    URL,
    crypto: globalThis.crypto,
    location: { origin },
    HTMLScriptElement: ScriptElement,
    ErrorEvent: class {},
    document: {
      readyState: "complete",
      documentElement: new Element(),
      createElement: () => new Element(),
    },
    window: {
      addEventListener(type: string, listener: (typeof listeners)[number], capture: boolean) {
        if (type === "error" && capture) listeners.push(listener);
      },
    },
    fetch(url: string, { body }: { body: string }) {
      traces.push({ url, body });
      return Promise.resolve({ ok: true });
    },
  });
  const scriptError = (src: string, declared = false) => {
    const target = new ScriptElement(src, declared);
    for (const listener of listeners) listener({ target });
  };
  return { scriptError, dialogs, traces };
};

const segment = Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u));

tests(declarations, {
  "ignores-external-scripts": property(
    {
      host: segment,
      version: segment,
      bundle: segment,
      suffix: Schema.Literals(["", "?v=123#entry"]),
    },
    ({ host, version, bundle, suffix }) =>
      Effect.sync(() => {
        const { scriptError, dialogs, traces } = runBootstrap();
        const asset = `/_executor/assets/${version}/${bundle}.js`;
        scriptError(`https://${host}.analytics.example.net/beacon.min.js`);
        scriptError(`https://${host}.example.net${asset}`);
        scriptError(`${origin}:8443${asset}`);
        scriptError(`${origin}/${bundle}.js`);
        scriptError(`${origin}${asset}.css`);
        scriptError("");
        expect(dialogs).toHaveLength(0);
        expect(traces).toHaveLength(0);

        for (const path of [`${bundle}.mjs`, `${bundle}.cjs`, `/${bundle}.js`]) {
          const html = versionDocument(`<script src="${path}"></script>`, version);
          const src = html.match(/src="([^"]+)"/u)?.[1];
          expect(src).toBe(path.startsWith("/") ? path : `/_executor/assets/${version}/${path}`);
          const app = runBootstrap();
          app.scriptError(`${origin}${src}${suffix}`, html.includes("data-executor-app-script"));
          expect(app.dialogs).toHaveLength(1);
          expect(app.traces).toHaveLength(1);
          expect(app.traces[0]?.body).not.toContain("?v=123");
        }
        scriptError(`${origin}${asset}${suffix}`);
        expect(dialogs).toEqual([expect.stringContaining("This app could not load")]);
        expect(dialogs[0]).toContain("Reload page");
        expect(traces).toHaveLength(1);
        expect(traces[0]?.url).toBe("/_executor/api/telemetry/traces");
        expect(traces[0]?.body).toContain(JSON.stringify(asset));
        expect(traces[0]?.body).not.toContain("?v=123");
        expect(traces[0]?.body).not.toContain("#entry");
      }),
    { runs: 25 },
  ),
});
