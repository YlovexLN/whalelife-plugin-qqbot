/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Outbound, parsePeer, splitText } from "../src/outbound.ts";
import { ApiError } from "../src/api.ts";
import { DeliveryLedgers, countsOf } from "../src/delivery-ledger.ts";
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
  assert.deepEqual(h.calls[0].body, { file_type: 1, url: "https://example.com/a.png" });
  assert.equal(h.calls[1].body.msg_type, 7);
  assert.equal(h.calls[1].body.media.file_info, "FILE_INFO");
  assert.equal(h.calls[1].body.msg_seq, 1);
});

test("本地文件按 file_data 上传并发送", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qqbot-outbound-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "pic.png");
  const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  await writeFile(file, bytes);
  const h = harness();
  h.outbound.noteIncoming("group:G1:U1", "M7");
  await h.outbound.sendImage("group:G1:U1", file, "M7");
  assert.equal(h.calls[0].kind, "upload-group");
  assert.equal(h.calls[0].body.file_type, 1);
  assert.equal(h.calls[0].body.url, undefined);
  assert.equal(h.calls[0].body.file_data, Buffer.from(bytes).toString("base64"));
  assert.equal(h.calls[1].body.msg_type, 7);
  assert.equal(h.calls[1].body.media.file_info, "FILE_INFO");
});

test("sendImage 接受 base64 对象来源", async () => {
  const h = harness();
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  await h.outbound.sendImage("c2c:U1", { data: Buffer.from(bytes).toString("base64"), name: "photo.jpg" });
  assert.equal(h.calls[0].kind, "upload-direct");
  assert.equal(h.calls[0].body.file_type, 1);
  assert.equal(h.calls[0].body.file_data, Buffer.from(bytes).toString("base64"));
  assert.equal(h.calls[1].body.msg_type, 7);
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
  const control = { failAt: options.failAt ?? 0 };
  const send = async (kind: "direct" | "group", id: string, body: any, signal?: AbortSignal) => {
    calls.push({ kind, id, body, signal });
    options.onCall?.(calls.length);
    if (control.failAt === calls.length) throw options.failure ?? new Error("boom");
    return { id: "MID" + calls.length };
  };
  const api = {
    sendDirectMessage: (id: string, body: any, signal?: AbortSignal) => send("direct", id, body, signal),
    sendGroupMessage: (id: string, body: any, signal?: AbortSignal) => send("group", id, body, signal),
    uploadDirectFile: async () => "FILE_INFO",
    uploadGroupFile: async () => "FILE_INFO",
  };
  const files = new Map<string, unknown>();
  const ledgers = new DeliveryLedgers({
    read: async <T,>(name: string) => (files.get(name) ?? {}) as T,
    save: async <T,>(name: string, value: T) => { files.set(name, value); },
  }, () => 100);
  const outbound = new Outbound({
    api: api as any,
    settings: () => settings,
    now: () => 0,
    ledger: ledgers,
    ...(options.defaultWait ? {} : { wait: async (ms: number) => { waits.push(ms); } }),
  });
  return { outbound, calls, waits, settings, files, ledgers, control };
}

test("开启分段后按自然边界逐条发送，并保留配置的间隔", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 6 } });
  h.outbound.noteIncoming("c2c:U1", "M10");
  await h.outbound.send({ peer: "c2c:U1", text: "你好。世界！再见。", replyTo: "M10" });
  assert.deepEqual(h.calls.map((call) => call.body.content), ["你好。世界！", "再见。"]);
  assert.deepEqual(h.waits, [50]);
  assert.deepEqual(h.calls.map((call) => call.body.msg_seq), [1, 2]);
});


test("空行分段：两段短回复会发成两条消息", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 40 } });
  h.outbound.noteIncoming("c2c:U1", "M20");
  const text = "在看窗外 天黑得早 雪压着屋檐 一直没化\n\n你那边呢 吃过了没";
  await h.outbound.send({ peer: "c2c:U1", text, replyTo: "M20" });
  assert.equal(h.calls.length, 2);
  // 段落空行只用于切分，发出去的两条都不带首尾空白。
  assert.equal(h.calls[0].body.content, "在看窗外 天黑得早 雪压着屋檐 一直没化");
  assert.equal(h.calls[1].body.content, "你那边呢 吃过了没");
  assert.deepEqual(h.calls.map((call) => call.body.msg_seq), [1, 2]);
});


test("线上真实样例：段落空行不会变成一条空消息", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 40 } });
  h.outbound.noteIncoming("c2c:U1", "M30");
  const text = "手给我 我捂热了再还你\n\n穿得够不够 就这一件可不行";
  await h.outbound.send({ peer: "c2c:U1", text, replyTo: "M30" });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls.map((call) => call.body.content), ["手给我 我捂热了再还你", "穿得够不够 就这一件可不行"]);
  assert.ok(h.calls.every((call) => call.body.content === call.body.content.trim()));
});

test("账本记录的是规整后的文本，续发不会重放空行", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 40 } });
  h.outbound.noteIncoming("c2c:U1", "M31");
  const text = "甲\n\n乙";
  await h.outbound.send({ peer: "c2c:U1", text, replyTo: "M31", deliveryId: "delivery_test_trim" });
  const ledger = [...h.files.values()].find((value: any) => value && value.texts) as any;
  assert.deepEqual(ledger.texts, ["甲", "乙"]);
  assert.ok(ledger.texts.every((line: string) => line === line.trim()));
});

test("连续多个空行也只切成两条，不产生空消息", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 40 } });
  h.outbound.noteIncoming("c2c:U1", "M32");
  await h.outbound.send({ peer: "c2c:U1", text: "甲\n\n\n\n乙", replyTo: "M32" });
  assert.deepEqual(h.calls.map((call) => call.body.content), ["甲", "乙"]);
});
test("空行分段导致段数超上限时退回按长度分段，而不是整条不发", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 1, segmentMaxParts: 2 } });
  h.outbound.noteIncoming("c2c:U1", "M21");
  const text = "甲\n\n乙\n\n丙";
  await h.outbound.send({ peer: "c2c:U1", text, replyTo: "M21" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.content, text);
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

test("空文本与纯空白不触发发送，但留下 skipped 回执", async () => {
  const h = segHarness();
  await h.outbound.send({ peer: "c2c:U1", text: "   \n " });
  assert.equal(h.calls.length, 0);
  assert.equal(h.outbound.lastDelivery()!.status, "skipped");
  assert.equal(h.outbound.lastDelivery()!.total, 0);
});

/* ---------------- 失败分类 ---------------- */

test("5xx 与超时记结果未知，只有平台明确拒绝才算未发送", async () => {
  const cases: Array<{ error: unknown; expect: string }> = [
    { error: new ApiError("网关错误", 502), expect: "unknown" },
    { error: new ApiError("请求超时", 408), expect: "unknown" },
    { error: Object.assign(new Error("timeout"), { name: "TimeoutError" }), expect: "unknown" },
    { error: new TypeError("fetch failed"), expect: "unknown" },
    { error: new ApiError("内容不合规", 400, 200), expect: "failed" },
    { error: new ApiError("业务拒绝", 200, 100), expect: "failed" },
    { error: new ApiError("限流", 429), expect: "failed" },
  ];
  for (const item of cases) {
    const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 1, failure: item.error });
    h.outbound.noteIncoming("c2c:U1", "MF");
    let caught: any;
    try { await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。", replyTo: "MF" }); }
    catch (error) { caught = error; }
    assert.equal(caught?.status, item.expect, String((item.error as any)?.message));
  }
});

/* ---------------- 分段上限 ---------------- */

test("分段数超过上限时整条都不发送", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2, segmentMaxParts: 2 } });
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。" }),
    /超过上限 2 条/,
  );
  assert.equal(h.calls.length, 0);
});

test("默认上限是 8 段", () => {
  assert.equal(DEFAULTS.segmentMaxParts, 8);
});

test("工具类发送用 segment:false 时不走分段", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 } });
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。" }, { segment: false });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.content, "甲。乙。丙。");
});

/* ---------------- 账本：幂等与续发 ---------------- */

test("同一 deliveryId 重入时只补发未发送的段", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 2, failure: new ApiError("拒绝", 400) });
  h.outbound.noteIncoming("c2c:U1", "M20");
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。丁。", replyTo: "M20", deliveryId: "D1" }));
  assert.equal(h.calls.length, 2);
  const ledger = await h.ledgers.load("D1");
  assert.ok(ledger);
  assert.deepEqual(countsOf(ledger!), { total: 4, sent: 1, notSent: 3, unknown: 0 });

  h.control.failAt = 0;
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。丁。", replyTo: "M20", deliveryId: "D1" });
  assert.deepEqual(h.calls.slice(2).map((call) => call.body.content), ["乙。", "丙。", "丁。"]);
});

test("账本显示全部送达时不再重发", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 } });
  h.outbound.noteIncoming("c2c:U1", "M21");
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。", replyTo: "M21", deliveryId: "D2" });
  const before = h.calls.length;
  await h.outbound.send({ peer: "c2c:U1", text: "甲。乙。", replyTo: "M21", deliveryId: "D2" });
  assert.equal(h.calls.length, before);
  assert.equal(h.outbound.lastDelivery()!.status, "sent");
});

test("原文变化后拒绝续发", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 1, failure: new ApiError("拒绝", 400) });
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。", deliveryId: "D3" }));
  await assert.rejects(
    () => h.outbound.send({ peer: "c2c:U1", text: "另。乙。", deliveryId: "D3" }),
    /原文已经变化/,
  );
});

test("存在结果未知的分段时禁止续发", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 2, failure: new TypeError("fetch failed") });
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", deliveryId: "D4" }));
  const ledger = await h.ledgers.load("D4");
  assert.equal(countsOf(ledger!).unknown, 1);
  const before = h.calls.length;
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", deliveryId: "D4" }), /禁止自动续发/);
  assert.equal(h.calls.length, before);
});

test("续发接口只发送未完成段", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 2, failure: new ApiError("拒绝", 400) });
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", deliveryId: "D5" }));
  h.control.failAt = 0;
  const report = await h.outbound.resume("D5");
  assert.equal(report.status, "sent");
  assert.deepEqual(h.calls.slice(2).map((call) => call.body.content), ["乙。", "丙。"]);
});

/* ---------------- 被动窗口额度 ---------------- */

test("失败的段不占用被动回复次数", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 2 }, failAt: 2, failure: new ApiError("拒绝", 400) });
  h.outbound.noteIncoming("c2c:U1", "M30");
  await assert.rejects(() => h.outbound.send({ peer: "c2c:U1", text: "甲。乙。丙。", replyTo: "M30" }));
  assert.equal(h.outbound.window("c2c:U1")!.used, 1);
});

/* ---------------- 系统标注过滤 ---------------- */

const SOURCE_LABEL = '【历史来源 {"plugin":"qqbot","channel":"qqbot","platform":"QQ 官方机器人"}；消息时间 2026-12-13 00:50 UTC+8】';

test("发送前去掉历史来源标注，QQ 端收不到这一段", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 1 } });
  h.outbound.noteIncoming("c2c:U1", "M40");
  await h.outbound.send({ peer: "c2c:U1", text: SOURCE_LABEL + "\n来了 别急 我把外头的衣裳脱了", replyTo: "M40" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.content, "来了 别急 我把外头的衣裳脱了");
});

test("整条回复只有历史来源标注时不发送", async () => {
  const h = segHarness();
  h.outbound.noteIncoming("c2c:U1", "M41");
  await h.outbound.send({ peer: "c2c:U1", text: SOURCE_LABEL, replyTo: "M41" });
  assert.equal(h.calls.length, 0);
  assert.equal(h.outbound.lastDelivery()!.status, "skipped");
});

test("账本记录的是去掉标注后的文本，续发不会重放标注", async () => {
  const h = segHarness({ settings: { segmentMaxChars: 300, segmentMinChars: 1 } });
  h.outbound.noteIncoming("c2c:U1", "M42");
  await h.outbound.send({ peer: "c2c:U1", text: SOURCE_LABEL + "\n甲\n\n乙", replyTo: "M42", deliveryId: "delivery_test_label" });
  const ledger = [...h.files.values()].find((value: any) => value && value.texts) as any;
  assert.deepEqual(ledger.texts, ["甲", "乙"]);
  assert.ok(ledger.texts.every((text: string) => !text.includes("历史来源")));
});

