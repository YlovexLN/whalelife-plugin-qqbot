/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Outbound, parsePeer, splitText } from "../src/outbound.ts";
import { ApiError } from "../src/api.ts";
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

/* ---------------- 分段发送 ---------------- */

function segHarness(options: {
  settings?: Partial<Settings>;
  failAt?: number;
  failure?: unknown;
  onCall?: (count: number) => void;
  defaultWait?: boolean;
} = {}) {
  const calls: any[] = [];
  const waits: number[] = [];
  const settings: Settings = {
    ...DEFAULTS, appId: "1", appSecret: "s",
    segmentEnabled: true, segmentMaxChars: 6, segmentMinChars: 1, segmentIntervalMs: 50,
    ...options.settings,
  };
  const send = async (kind: "direct" | "group", id: string, body: any, signal?: AbortSignal) => {
    calls.push({ kind, id, body, signal });
    options.onCall?.(calls.length);
    if (options.failAt === calls.length) throw options.failure ?? new Error("boom");
    return {};
  };
  const api = {
    sendDirectMessage: (id: string, body: any, signal?: AbortSignal) => send("direct", id, body, signal),
    sendGroupMessage: (id: string, body: any, signal?: AbortSignal) => send("group", id, body, signal),
    uploadDirectFile: async () => "FILE_INFO",
    uploadGroupFile: async () => "FILE_INFO",
  };
  const outbound = new Outbound({
    api: api as any,
    settings: () => settings,
    now: () => 0,
    ...(options.defaultWait ? {} : { wait: async (ms: number) => { waits.push(ms); } }),
  });
  return { outbound, calls, waits, settings };
}

test("开启分段后按自然边界逐条发送，并保留配置的间隔", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 6 } });
  h.outbound.noteIncoming("c2c:U1", "M10");
  await h.outbound.send({ peer: "c2c:U1", text: "你好。世界！再见。", replyTo: "M10" });
  assert.deepEqual(h.calls.map((call) => call.body.content), ["你好。世界！", "再见。"]);
  assert.deepEqual(h.waits, [50]);
  assert.deepEqual(h.calls.map((call) => call.body.msg_seq), [1, 2]);
});

test("关闭分段时保持原有单条发送行为", async () => {
  const h = segHarness({ settings: { segmentEnabled: false } });
  h.outbound.noteIncoming("c2c:U1", "M11");
  await h.outbound.send({ peer: "c2c:U1", text: "你好。世界！再见。", replyTo: "M11" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.content, "你好。世界！再见。");
});

test("分段只在配置的场景生效", async () => {
  const h = segHarness({ settings: { segmentDirect: false, segmentGroup: true, segmentMaxChars: 2 } });
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。" });
  assert.equal(h.calls.length, 1);
  await h.outbound.send({ peer: "group:G1:U1", text: "甲。乙。丙。" });
  assert.deepEqual(h.calls.slice(1).map((call) => call.body.content), ["甲。", "乙。", "丙。"]);
});

test("取消信号在段与段之间停止，不发送剩余分段", async () => {
  const controller = new AbortController();
  const h = segHarness({
    settings: { segmentMaxChars: 2, segmentIntervalMs: 10 },
    defaultWait: true,
    onCall: (count) => { if (count === 1) controller.abort(); },
  });
  h.outbound.noteIncoming("c2c:U1", "M12");
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。丁。", replyTo: "M12" }, { signal: controller.signal }),
    (error: any) => error.name === "SegmentDeliveryError" && error.status === "cancelled" && error.sent === 1 && error.total === 4,
  );
  assert.equal(h.calls.length, 1);
  const report = h.outbound.lastDelivery()!;
  assert.deepEqual(report.receipts.map((item) => item.status), ["sent", "skipped", "skipped", "skipped"]);
});

test("平台明确拒绝第 3 段时记录部分成功，不重放已发送内容", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 3, failure: new ApiError("消息被拒绝", 400, 100) });
  h.outbound.noteIncoming("c2c:U1", "M13");
  let caught: any;
  try {
    await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。丁。", replyTo: "M13" });
  } catch (error) { caught = error; }
  assert.equal(caught?.name, "SegmentDeliveryError");
  assert.equal(caught?.status, "partial");
  assert.equal(caught?.sent, 2);
  assert.equal(caught?.total, 4);
  assert.match(caught.message, /发送中断：2\/4 段已确认送达/);
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.outbound.lastDelivery()!.receipts.map((item) => item.status), ["sent", "sent", "failed", "skipped"]);
});

test("首段被平台拒绝时标记为未发送", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 1, failure: new ApiError("内容不合规", 400, 200) });
  h.outbound.noteIncoming("c2c:U1", "M14");
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。", replyTo: "M14" }),
    (error: any) => error.status === "failed" && error.sent === 0 && /没有发送任何内容/.test(error.message),
  );
  assert.equal(h.calls.length, 1);
});

test("网络中断无法判断是否送达时标记为结果未知并停止", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 2, failure: new TypeError("fetch failed") });
  h.outbound.noteIncoming("c2c:U1", "M15");
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", replyTo: "M15" }),
    (error: any) => error.status === "unknown" && error.sent === 1 && /发送结果未知/.test(error.message),
  );
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.outbound.lastDelivery()!.receipts.map((item) => item.status), ["sent", "unknown", "skipped"]);
});

test("全部送达时逐段回执完整", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 } });
  h.outbound.noteIncoming("c2c:U1", "M16");
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", replyTo: "M16" });
  const report = h.outbound.lastDelivery()!;
  assert.equal(report.status, "sent");
  assert.equal(report.sent, 3);
  assert.equal(report.total, 3);
  assert.equal(report.segmented, true);
  assert.deepEqual(report.receipts.map((item) => item.index), [1, 2, 3]);
  assert.ok(report.receipts.every((item) => item.status === "sent" && item.msgId === "M16"));
});

test("分段数超过被动回复余量时，在发送第一条前失败", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 } });
  h.outbound.noteIncoming("c2c:U1", "M17");
  await h.outbound.send({ peer: "c2c:U1", text: "一", replyTo: "M17" });
  await h.outbound.send({ peer: "c2c:U1", text: "二", replyTo: "M17" });
  const before = h.calls.length;
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", replyTo: "M17" }),
    /被动回复窗口只剩 2 条/,
  );
  assert.equal(h.calls.length, before);
});

test("空文本与纯空白不触发发送", async () => {
  const h = segHarness();
  await h.outbound.send({ peer: "c2c:U1", text: "   \n " });
  assert.equal(h.calls.length, 0);
  assert.equal(h.outbound.lastDelivery(), null);
});
