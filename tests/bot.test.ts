/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Bot } from "../src/bot.ts";
import { sanitize } from "../src/config.ts";
import { FakeSocket, fakeTimers, flush, jsonFetch } from "./helpers.ts";

const logger = { info() {}, warn() {}, error() {} };

function harness(raw: Record<string, unknown> = {}) {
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
  const { fetch, calls } = jsonFetch((url) => {
    if (url.endsWith("/app/getAppAccessToken")) return { body: { access_token: "T", expires_in: "7200" } };
    if (url.includes("/gateway/bot")) return { body: { url: "wss://example/ws", shards: 1 } };
    return { body: { id: "MSG", timestamp: "now" } };
  });
  const bot = new Bot({
    settings: sanitize({ appId: "APP1", appSecret: "SECRET", ...raw }),
    save: async (next) => { saved.push(next); },
    channels: channels as any,
    logger,
    fetch,
    makeSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    timers: clock.timers,
    now: clock.now,
  });
  return { bot, adapters, handles, saved, calls, sockets, clock };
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
