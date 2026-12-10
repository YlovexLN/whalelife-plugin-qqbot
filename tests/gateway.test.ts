/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Gateway } from "../src/gateway.ts";
import { INTENT_GROUP_AND_C2C } from "../src/events.ts";
import { FakeSocket, fakeTimers, flush } from "./helpers.ts";

function harness(options: { shards?: number } = {}) {
  const clock = fakeTimers();
  const sockets: FakeSocket[] = [];
  const statuses: string[] = [];
  const events: Array<{ type: string; data: any }> = [];
  const gateway = new Gateway({
    api: { gatewayBot: async () => ({ url: "wss://example/ws", shards: options.shards ?? 1 }) },
    token: async () => "TOKEN",
    intents: INTENT_GROUP_AND_C2C,
    makeSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    timers: clock.timers,
    now: clock.now,
    random: () => 0.5,
    onEvent: (type, data) => { events.push({ type, data }); },
    onStatus: (status) => { statuses.push(status); },
  });
  return { gateway, sockets, statuses, events, clock };
}

async function ready(harnessValue: ReturnType<typeof harness>) {
  await harnessValue.gateway.start();
  await flush();
  const socket = harnessValue.sockets.at(-1)!;
  socket.open();
  socket.server({ op: 10, d: { heartbeat_interval: 45000 } });
  await flush();
  socket.server({ op: 0, s: 1, t: "READY", d: { session_id: "S1", user: { id: "1" } } });
  await flush();
  return socket;
}

test("Hello 之后发 Identify，token 带 QQBot 前缀与正确 intents", async () => {
  const h = harness();
  const socket = await ready(h);
  const identify = socket.json().find((item) => item.op === 2);
  assert.ok(identify);
  assert.equal(identify.d.token, "QQBot TOKEN");
  assert.equal(identify.d.intents, INTENT_GROUP_AND_C2C);
  assert.deepEqual(identify.d.shard, [0, 1]);
  assert.equal(h.gateway.status, "online");
});

test("心跳按周期发送并带上最新的 s", async () => {
  const h = harness();
  const socket = await ready(h);
  assert.equal(socket.json().some((item) => item.op === 1), false);
  await h.clock.advance(45000);
  const heartbeat = socket.json().find((item) => item.op === 1);
  assert.ok(heartbeat);
  assert.equal(heartbeat.d, 1);
});

test("断线后用 session_id 发 Resume 并带 seq", async () => {
  const h = harness();
  const socket = await ready(h);
  socket.close(4009);
  await flush();
  await h.clock.advance(1000);
  const resumed = h.sockets.at(-1)!;
  assert.notEqual(resumed, socket);
  resumed.open();
  resumed.server({ op: 10, d: { heartbeat_interval: 45000 } });
  await flush();
  const resume = resumed.json().find((item) => item.op === 6);
  assert.ok(resume);
  assert.equal(resume.d.session_id, "S1");
  assert.equal(resume.d.seq, 1);
});

test("4006 会丢掉 session 并重新 Identify", async () => {
  const h = harness();
  const socket = await ready(h);
  socket.close(4006);
  await flush();
  await h.clock.advance(1000);
  const next = h.sockets.at(-1)!;
  next.open();
  next.server({ op: 10, d: { heartbeat_interval: 45000 } });
  await flush();
  assert.ok(next.json().some((item) => item.op === 2));
  assert.equal(next.json().some((item) => item.op === 6), false);
});

test("4014 无权限直接停止重连并给出原因", async () => {
  const h = harness();
  const socket = await ready(h);
  socket.close(4014);
  await flush();
  await h.clock.advance(60000);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.gateway.status, "error");
  assert.match(h.gateway.detail, /权限/);
});

test("4915 封禁同样停止重连", async () => {
  const h = harness();
  const socket = await ready(h);
  socket.close(4915);
  await flush();
  await h.clock.advance(120000);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.gateway.status, "error");
});

test("订阅事件会转给 onEvent，READY/RESUMED 不转发", async () => {
  const h = harness();
  const socket = await ready(h);
  socket.server({ op: 0, s: 2, t: "C2C_MESSAGE_CREATE", d: { id: "M1", content: "hi" } });
  await flush();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].type, "C2C_MESSAGE_CREATE");
});

test("stop 之后不再重连且定时器清空", async () => {
  const h = harness();
  const socket = await ready(h);
  h.gateway.stop();
  await flush();
  socket.close(4009);
  await h.clock.advance(60000);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.clock.pending(), 0);
});
