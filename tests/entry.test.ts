/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/**
 * 生产入口回归：从 index.ts 的 apply 出发，走完网关握手与入站事件。
 * 覆盖 issue #56 反馈的缺陷——入口不注入 fetch 时，图片必须仍能下载并交给主干。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { apply } from "../index.ts";
import { FakeSocket, flush } from "./helpers.ts";

const IMAGE_URL = "https://cdn.example.test/a.png";
const SETTINGS = { appId: "APP1", appSecret: "SECRET" };

function png(): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

function jsonResponse(body: unknown): any {
  const text = JSON.stringify(body);
  return {
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: async () => text,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function binaryResponse(bytes: Uint8Array): any {
  const copy = bytes.slice();
  return {
    status: 200,
    ok: true,
    headers: { get: (name: string) => (name === "content-length" ? String(copy.byteLength) : null) },
    text: async () => "",
    json: async () => ({}),
    arrayBuffer: async () => copy.buffer,
  };
}

type Harness = {
  ctx: any;
  received: any[];
  warns: string[];
  adapters: any[];
  disposers: Array<() => void>;
};

function context(settings: Record<string, unknown>): Harness {
  const received: any[] = [];
  const warns: string[] = [];
  const adapters: any[] = [];
  const disposers: Array<() => void> = [];
  const ctx: any = {
    apiVersion: "1.0.0",
    logger: {
      info() {},
      warn(message: string) { warns.push(String(message)); },
      error() {},
    },
    signal: new AbortController().signal,
    config: {
      read: async (file?: string) => (file === undefined || file === "config.json" ? settings : {}),
      save: async () => {},
    },
    channels: {
      register(adapter: any) {
        adapters.push(adapter);
        return {
          dispose() {},
          receive: async (message: any) => { received.push(message); return { status: "accepted" }; },
        };
      },
    },
    web: { page: () => () => {}, api: () => () => {} },
    tools: { register: () => () => {} },
    provide() {},
    effect(fn: () => unknown) {
      const value = fn();
      if (typeof value === "function") disposers.push(value as () => void);
      return value;
    },
  };
  return { ctx, received, warns, adapters, disposers };
}

async function boot(settings: Record<string, unknown>, imageBytes: Uint8Array) {
  const harness = context(settings);
  const calls: string[] = [];
  const sockets: FakeSocket[] = [];
  const globals = globalThis as any;
  const previousFetch = globals.fetch;
  const previousWebSocket = globals.WebSocket;

  class FakeWebSocket extends FakeSocket {
    url: string;
    constructor(url: string) {
      super();
      this.url = url;
      sockets.push(this);
    }
  }

  globals.WebSocket = FakeWebSocket;
  globals.fetch = async (url: string) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith("/app/getAppAccessToken")) return jsonResponse({ access_token: "T", expires_in: "7200" });
    if (target.includes("/gateway/bot")) return jsonResponse({ url: "wss://gateway.example.test/ws", shards: 1 });
    if (target === IMAGE_URL) return binaryResponse(imageBytes);
    return jsonResponse({ id: "MSG1", timestamp: "now" });
  };

  const cleanup = () => {
    for (const dispose of harness.disposers) {
      try { dispose(); } catch { /* 已释放 */ }
    }
    globals.fetch = previousFetch;
    globals.WebSocket = previousWebSocket;
  };

  try {
    await apply(harness.ctx);
    await flush();
  } catch (error) {
    cleanup();
    throw error;
  }
  return { ...harness, calls, sockets, cleanup };
}

async function handshake(socket: FakeSocket): Promise<void> {
  socket.open();
  socket.server({ op: 10, d: { heartbeat_interval: 30000 } });
  await flush();
  socket.server({ op: 0, s: 1, t: "READY", d: { session_id: "S1" } });
  await flush();
}

async function dispatch(socket: FakeSocket, data: unknown): Promise<void> {
  socket.server({ op: 0, s: 2, t: "C2C_MESSAGE_CREATE", d: data });
  await flush();
  await flush();
}

test("生产入口：图文消息把正文与一张 PNG 交给主干", async (t) => {
  const app = await boot(SETTINGS, png());
  t.after(app.cleanup);
  assert.equal(app.sockets.length, 1, "入口应建立一条网关连接");
  await handshake(app.sockets[0]);
  await dispatch(app.sockets[0], {
    id: "M1", content: "看图", author: { user_openid: "U1" },
    attachments: [{ url: IMAGE_URL, content_type: "image/png" }],
  });

  assert.equal(app.received.length, 1);
  assert.equal(app.received[0].text, "看图");
  assert.equal(app.received[0].peer, "c2c:U1");
  assert.equal(app.received[0].images.length, 1);
  assert.equal(app.received[0].images[0].mimeType, "image/png");
  assert.equal(app.received[0].images[0].data.byteLength, 32);
  assert.ok(app.calls.includes(IMAGE_URL), "应真的请求过附件地址");
});

test("生产入口：纯图消息（空正文）也能交给主干", async (t) => {
  const app = await boot(SETTINGS, png());
  t.after(app.cleanup);
  assert.equal(app.sockets.length, 1);
  await handshake(app.sockets[0]);
  await dispatch(app.sockets[0], {
    id: "M2", content: "", author: { user_openid: "U1" },
    attachments: [{ url: IMAGE_URL, content_type: "image/png" }],
  });

  assert.equal(app.received.length, 1, "空正文但有图片时应交给主干");
  assert.equal(app.received[0].text, "");
  assert.equal(app.received[0].images.length, 1);
  assert.equal(app.received[0].images[0].mimeType, "image/png");
});

test("生产入口：无正文且附件不可用时不再交给主干", async (t) => {
  const app = await boot(SETTINGS, new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]));
  t.after(app.cleanup);
  assert.equal(app.sockets.length, 1);
  await handshake(app.sockets[0]);
  await dispatch(app.sockets[0], {
    id: "M3", content: "", author: { user_openid: "U1" },
    attachments: [{ url: IMAGE_URL, content_type: "image/gif" }],
  });

  assert.equal(app.received.length, 0);
  assert.ok(app.warns.some((item) => item.includes("没有可用正文或图片")));
});
