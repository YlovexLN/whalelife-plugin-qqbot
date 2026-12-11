/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Bot } from "../src/bot.ts";
import { sanitize } from "../src/config.ts";
import { DeliveryLedgers } from "../src/delivery-ledger.ts";
import { FakeSocket, fakeTimers, flush, jsonFetch } from "./helpers.ts";

const logger = { info() {}, warn() {}, error() {} };

function harness(raw: Record<string, unknown> = {}, options: { failFromCall?: number } = {}) {
  const adapters: any[] = [];
  const handles: any[] = [];
  const saved: any[] = [];
  const clock = fakeTimers();
  const sockets: FakeSocket[] = [];
  const channels = {
    supportsActivePersona: true,
    register(adapter: any) {
      adapters.push(adapter);
      const handle = { disposed: false, dispose() { this.disposed = true; }, receive: async () => ({ status: "sent" }) };
      handles.push(handle);
      return handle;
    },
  };
  let sends = 0;
  const { fetch, calls } = jsonFetch((url) => {
    if (url.endsWith("/app/getAppAccessToken")) return { body: { access_token: "T", expires_in: "7200" } };
    if (url.includes("/gateway/bot")) return { body: { url: "wss://example/ws", shards: 1 } };
    sends += 1;
    if (options.failFromCall && sends >= options.failFromCall) return { status: 400, body: { code: 100, message: "平台拒绝" } };
    return { body: { id: "MSG" + sends, timestamp: "now" } };
  });
  const files = new Map<string, unknown>();
  const ledger = new DeliveryLedgers({
    read: async <T,>(name: string) => (files.get(name) ?? {}) as T,
    save: async <T,>(name: string, value: T) => { files.set(name, value); },
  }, () => 100);
  const bot = new Bot({
    settings: sanitize({ appId: "APP1", appSecret: "SECRET", ...raw }),
    save: async (next) => { saved.push(next); },
    channels: channels as any,
    logger,
    fetch,
    makeSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    timers: clock.timers,
    now: clock.now,
    ledger,
  });
  return { bot, adapters, handles, saved, calls, sockets, clock, ledger, files };
}

test("启动时按 AppID 注册渠道并声明跟随当前人格", async () => {
  const h = harness();
  await h.bot.start();
  await flush();
  assert.equal(h.adapters.length, 1);
  assert.equal(h.adapters[0].id, "qqbot");
  assert.equal(h.adapters[0].account, "APP1");
  assert.equal(h.adapters[0].personaMode, "active");
  assert.equal(h.adapters[0].permission, "full");
});

test("缺少凭证时不连网关并给出可读原因", async () => {
  const h = harness({ appId: "", appSecret: "" });
  await h.bot.start();
  const status = h.bot.status();
  assert.equal(status.gateway, "error");
  assert.match(status.detail, /AppID/);
  assert.equal(h.sockets.length, 0);
});

test("保存设置会重建渠道并沿用新账号与权限", async () => {
  const h = harness();
  await h.bot.start();
  await flush();
  await h.bot.update({ appId: "APP2", appSecret: "SECRET2", permission: "ask", groupSession: "group" });
  await flush();
  assert.equal(h.saved.length, 1);
  assert.equal(h.saved[0].appId, "APP2");
  assert.equal(h.handles[0].disposed, true);
  assert.equal(h.adapters.length, 2);
  assert.equal(h.adapters[1].account, "APP2");
  assert.equal(h.adapters[1].permission, "ask");
});

test("发送文本走单聊消息接口", async () => {
  const h = harness();
  await h.bot.start();
  await flush();
  await h.bot.sendText("c2c:U1", "你好");
  const post = h.calls.find((call) => call.url.includes("/v2/users/U1/messages"));
  assert.ok(post);
  assert.equal(JSON.parse(post.init.body).content, "你好");
  assert.equal(h.bot.status().lastDelivery?.status, "sent");
});

test("stop 之后释放渠道并停止网关", async () => {
  const h = harness();
  await h.bot.start();
  await flush();
  h.bot.stop();
  await flush();
  assert.equal(h.handles[0].disposed, true);
  assert.equal(h.bot.status().gateway, "stopped");
});

test("工具发送用 segment:false 时保持单条消息", async () => {
  const h = harness({ segmentEnabled: true, segmentMaxChars: 2 });
  await h.bot.start();
  await flush();
  await h.bot.sendText("c2c:U1", "甲。乙。丙。", { segment: false });
  const posts = h.calls.filter((call) => call.url.includes("/v2/users/U1/messages"));
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0].init.body).content, "甲。乙。丙。");
});

test("分段失败后未完成的投递可被列出，重新进入时只补发未完成段", async () => {
  // segmentMaxChars 的下限是 50，用 60 个字凑出两段。
  const text = "甲。".repeat(30);
  const h = harness({ segmentEnabled: true, segmentMaxChars: 50, segmentIntervalMs: 0 }, { failFromCall: 2 });
  await h.bot.start();
  await flush();
  await assert.rejects(() => h.bot.send({ peer: "c2c:U1", text, deliveryId: "D1" }), (error: any) => error.status === "partial");
  const pending = await h.bot.pendingDeliveries();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].deliveryId, "D1");
  assert.equal(pending[0].texts.length, 2);

  const h2 = harness({ segmentEnabled: true, segmentMaxChars: 50, segmentIntervalMs: 0 });
  await h2.bot.start();
  await flush();
  await h2.bot.send({ peer: "c2c:U1", text, deliveryId: "D1" });
  assert.equal(h2.bot.status().lastDelivery!.status, "sent");
  assert.equal((await h2.bot.pendingDeliveries()).length, 0);
});

test("不注入 fetch 时图片下载回落到全局 fetch", async (t) => {
  const globals = globalThis as any;
  const previousFetch = globals.fetch;
  const clock = fakeTimers();
  const received: any[] = [];
  const sockets: FakeSocket[] = [];
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const imageUrl = "https://cdn.example.test/b.png";
  const mediaCalls: string[] = [];

  const response = (body: unknown) => ({
    status: 200, ok: true, headers: { get: () => null },
    text: async () => JSON.stringify(body), json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  globals.fetch = async (url: string) => {
    const target = String(url);
    if (target.endsWith("/app/getAppAccessToken")) return response({ access_token: "T", expires_in: "7200" });
    if (target.includes("/gateway/bot")) return response({ url: "wss://gateway.example.test/ws", shards: 1 });
    mediaCalls.push(target);
    return {
      status: 200, ok: true,
      headers: { get: (name: string) => (name === "content-length" ? String(bytes.byteLength) : null) },
      text: async () => "", json: async () => ({}),
      arrayBuffer: async () => bytes.slice().buffer,
    };
  };

  const bot = new Bot({
    settings: sanitize({ appId: "APP1", appSecret: "SECRET" }),
    save: async () => {},
    channels: {
      register() {
        return { dispose() {}, receive: async (message: any) => { received.push(message); return { status: "accepted" }; } };
      },
    } as any,
    logger,
    makeSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    timers: clock.timers,
    now: clock.now,
  });
  t.after(() => {
    bot.stop();
    globals.fetch = previousFetch;
  });

  await bot.start();
  await flush();
  const socket = sockets[0];
  socket.open();
  socket.server({ op: 10, d: { heartbeat_interval: 30000 } });
  await flush();
  socket.server({ op: 0, s: 1, t: "READY", d: { session_id: "S1" } });
  await flush();
  socket.server({ op: 0, s: 2, t: "C2C_MESSAGE_CREATE", d: {
    id: "M20", content: "看图", author: { user_openid: "U1" },
    attachments: [{ url: imageUrl, content_type: "image/png" }],
  } });
  await flush();
  await flush();

  assert.equal(received.length, 1);
  assert.equal(received[0].images.length, 1);
  assert.equal(received[0].images[0].mimeType, "image/png");
  assert.deepEqual(mediaCalls, [imageUrl]);
});
