/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Outbound, parsePeer, splitText } from "../src/outbound.ts";
import { DEFAULTS, type Settings } from "../src/config.ts";

function harness(overrides: Partial<Settings> = {}) {
  const calls: any[] = [];
  let now = 0;
  const settings: Settings = { ...DEFAULTS, appId: "1", appSecret: "s", ...overrides };
  const api = {
    sendDirectMessage: async (id: string, body: any) => { calls.push({ kind: "direct", id, body }); return {}; },
    sendGroupMessage: async (id: string, body: any) => { calls.push({ kind: "group", id, body }); return {}; },
    uploadDirectFile: async (id: string, body: any) => { calls.push({ kind: "upload-direct", id, body }); return "FILE_INFO"; },
    uploadGroupFile: async (id: string, body: any) => { calls.push({ kind: "upload-group", id, body }); return "FILE_INFO"; },
  };
  const outbound = new Outbound({ api: api as any, settings: () => settings, now: () => now });
  return { outbound, calls, settings, setNow: (value: number) => { now = value; } };
}

test("peer 解析支持单聊与两种群聊形态", () => {
  assert.deepEqual(parsePeer("c2c:U1"), { kind: "direct", user: "U1" });
  assert.deepEqual(parsePeer("group:G1:U2"), { kind: "group", group: "G1", member: "U2" });
  assert.deepEqual(parsePeer("group:G1"), { kind: "group", group: "G1", member: "" });
  assert.equal(parsePeer("c2c:"), null);
  assert.equal(parsePeer("group:"), null);
  assert.equal(parsePeer("wechat:1"), null);
});

test("超长文本按段落切分", () => {
  const chunks = splitText("a".repeat(25), 10);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [10, 10, 5]);
  const broken = splitText("第一行内容\n第二行内容", 8);
  assert.equal(broken[0], "第一行内容");
});

test("同一条消息内多次回复 msg_seq 递增", async () => {
  const h = harness();
  h.outbound.noteIncoming("c2c:U1", "M1");
  await h.outbound.send({ peer: "c2c:U1", text: "一", replyTo: "M1" });
  await h.outbound.send({ peer: "c2c:U1", text: "二", replyTo: "M1" });
  assert.deepEqual(h.calls.map((call) => call.body.msg_seq), [1, 2]);
  assert.ok(h.calls.every((call) => call.body.msg_id === "M1"));
  assert.equal(h.calls[0].id, "U1");
});

test("单聊第 5 次回复被拒绝，除非允许主动消息", async () => {
  const h = harness();
  h.outbound.noteIncoming("c2c:U1", "M1");
  for (let index = 0; index < 4; index += 1) await h.outbound.send({ peer: "c2c:U1", text: "x", replyTo: "M1" });
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "x", replyTo: "M1" }), /被动回复窗口/);

  const active = harness({ allowActiveMessage: true });
  active.outbound.noteIncoming("c2c:U1", "M1");
  for (let index = 0; index < 4; index += 1) await active.outbound.send({ peer: "c2c:U1", text: "x", replyTo: "M1" });
  await active.outbound.send({ peer: "c2c:U1", text: "x", replyTo: "M1" });
  const last = active.calls.at(-1)!;
  assert.equal(last.body.msg_id, undefined);
  assert.equal(last.body.msg_seq, undefined);
});

test("群聊窗口 5 次且 60 分钟后过期", async () => {
  const h = harness();
  h.outbound.noteIncoming("group:G1:U1", "M2");
  for (let index = 0; index < 5; index += 1) await h.outbound.send({ peer: "group:G1:U1", text: "x", replyTo: "M2" });
  await assert.rejects(() => h.outbound.send({ peer: "group:G1:U1", text: "x", replyTo: "M2" }), /被动回复窗口/);

  const expired = harness();
  expired.setNow(0);
  expired.outbound.noteIncoming("group:G1:U1", "M3");
  expired.setNow(60 * 60 * 1000 + 1);
  await assert.rejects(() => expired.outbound.send({ peer: "group:G1:U1", text: "x", replyTo: "M3" }), /被动回复窗口/);
});

test("分段发送时每段各占一个 msg_seq", async () => {
  const h = harness({ maxChars: 100 });
  h.outbound.noteIncoming("c2c:U1", "M4");
  await h.outbound.send({ peer: "c2c:U1", text: "a".repeat(250), replyTo: "M4" });
  assert.deepEqual(h.calls.map((call) => call.body.msg_seq), [1, 2, 3]);
  assert.deepEqual(h.calls.map((call) => call.body.content.length), [100, 100, 50]);
});

test("发图先按 URL 上传再用 msg_type=7 发送", async () => {
  const h = harness();
  h.outbound.noteIncoming("group:G1:U1", "M5");
  await h.outbound.sendImage("group:G1:U1", "https://example.com/a.png", "M5");
  assert.equal(h.calls[0].kind, "upload-group");
  assert.equal(h.calls[0].body.file_type, 1);
  assert.equal(h.calls[1].body.msg_type, 7);
  assert.equal(h.calls[1].body.media.file_info, "FILE_INFO");
  assert.equal(h.calls[1].body.msg_seq, 1);
});

test("没有回复目标时按主动消息发送", async () => {
  const h = harness();
  await h.outbound.send({ peer: "c2c:U9", text: "主动问候" });
  assert.equal(h.calls[0].body.msg_id, undefined);
  assert.equal(h.calls[0].body.content, "主动问候");
});
