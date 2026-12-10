/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 测试替身：假时钟、假 socket、假 fetch，全部不触网。 */

export function fakeTimers(start = 0) {
  let clock = start;
  let nextId = 1;
  const jobs = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      set(fn: () => void, ms: number) { const id = nextId++; jobs.set(id, { at: clock + ms, fn }); return id; },
      clear(handle: unknown) { jobs.delete(handle as number); },
    },
    now: () => clock,
    async advance(ms: number) {
      clock += ms;
      for (const [id, job] of [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (job.at > clock) break;
        jobs.delete(id);
        job.fn();
        await flush();
      }
      await flush();
    },
    pending: () => jobs.size,
  };
}

export async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

export class FakeSocket {
  sent: string[] = [];
  closedWith: number | null = null;
  #listeners = new Map<string, Array<(event: any) => void>>();

  send(data: string) { this.sent.push(data); }
  close(code?: number) {
    if (this.closedWith !== null) return;
    this.closedWith = code ?? 1000;
    this.emit("close", { code: this.closedWith });
  }
  addEventListener(type: string, listener: (event: any) => void) {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }
  emit(type: string, event: any) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
  server(payload: unknown) { this.emit("message", { data: JSON.stringify(payload) }); }
  open() { this.emit("open", {}); }
  json(): any[] { return this.sent.map((item) => JSON.parse(item)); }
}

export function jsonFetch(handler: (url: string, init?: any) => { status?: number; body?: unknown }) {
  const calls: Array<{ url: string; init?: any }> = [];
  const fetch = async (url: string, init?: any) => {
    calls.push({ url, init });
    const result = handler(url, init);
    const text = typeof result.body === "string" ? result.body as string : JSON.stringify(result.body ?? {});
    return {
      status: result.status ?? 200,
      ok: (result.status ?? 200) < 400,
      text: async () => text,
      json: async () => JSON.parse(text),
      headers: { get: () => null },
      arrayBuffer: async () => new Uint8Array(0).buffer,
    };
  };
  return { fetch: fetch as any, calls };
}
