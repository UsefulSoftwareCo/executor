import type { OAuthRenewalAnswer, OAuthRenewalRequest } from "../contracts/oauth.ts";

export const renewalRelayScript = `import { DurableObject } from "cloudflare:workers";
const retention = 90 * 24 * 60 * 60 * 1000;
const part = 1_000_000;
const importKey = (key) => crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
const seal = async (key, answer) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { body, ...rest } = answer;
  const head = new TextEncoder().encode(JSON.stringify(rest));
  const plain = new Uint8Array(4 + head.byteLength + body.byteLength);
  new DataView(plain.buffer).setUint32(0, head.byteLength);
  plain.set(head, 4);
  plain.set(body, 4 + head.byteLength);
  return { iv, sealed: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(key), plain)) };
};
const open = async (key, { iv, sealed }) => {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await importKey(key), sealed);
  const start = 4 + new DataView(plain).getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 4, start - 4)));
  return { ...head, body: new Uint8Array(plain.slice(start)) };
};
export default {
  fetch() { return new Response(null, { status: 404 }); }
};
export class OAuthRenewals extends DurableObject {
  sending;
  keeping = Promise.resolve();
  async reach() {
    await this.keeping;
    await this.ctx.storage.get("answer");
    await this.ctx.storage.put("probe", 1);
    await this.ctx.storage.sync();
    await this.ctx.storage.delete("probe");
  }
  async exchange(key, request) {
    if (this.sending === undefined) {
      const sending = this.send(key, request).finally(() => { this.sending = undefined; });
      this.sending = sending;
      this.ctx.waitUntil(sending.catch(() => undefined));
    }
    return await this.sending;
  }
  async send(key, { url, method, headers, body }) {
    await this.keeping;
    const found = await this.ctx.storage.get("answer");
    if (found !== undefined) {
      const sealed = new Uint8Array(found.length);
      for (let index = 0; index * part < found.length; index++)
        sealed.set(await this.ctx.storage.get("part" + index), index * part);
      return { ...(await open(key, { iv: found.iv, sealed })), replayed: true, kept: found.kept };
    }
    // external: Cloudflare keeps, and bills, an object while a timer is pending, so AbortSignal.timeout would hold it for the full minute.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("The renewal took too long", "TimeoutError")), 60_000);
    let response, answer;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      answer = {
        status: response.status,
        headers: [...response.headers],
        body: new Uint8Array(await response.arrayBuffer()),
        answeredAt: Date.now(),
      };
    } finally {
      clearTimeout(timer);
    }
    const kept = crypto.randomUUID();
    if (response.ok) {
      this.keeping = this.keep(key, answer, kept);
      this.ctx.waitUntil(this.keeping);
    }
    return { ...answer, replayed: false, kept };
  }
  async keep(key, answer, kept) {
    try {
      const { iv, sealed } = await seal(key, answer);
      const entries = { answer: { kept, iv, length: sealed.byteLength } };
      for (let index = 0; index * part < sealed.byteLength; index++)
        entries["part" + index] = sealed.slice(index * part, (index + 1) * part);
      await this.ctx.storage.setAlarm(Date.now() + retention, { allowUnconfirmed: true });
      await this.ctx.storage.put(entries, { allowUnconfirmed: true });
      await this.ctx.storage.sync();
    } catch (error) {
      console.error("OAuth renewal answer could not be kept", error instanceof Error ? error.name : "unknown");
    }
  }
  async settle(kept) {
    await this.keeping;
    const found = await this.ctx.storage.get("answer");
    if (found?.kept !== kept) return;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}`;

export interface RenewalRelay {
  reach(): Promise<void>;
  exchange(key: Uint8Array, request: OAuthRenewalRequest): Promise<OAuthRenewalAnswer>;
  settle(kept: string): Promise<void>;
}

export interface RenewalRelays {
  idFromName(name: string): unknown;
  get(id: unknown): RenewalRelay;
}
