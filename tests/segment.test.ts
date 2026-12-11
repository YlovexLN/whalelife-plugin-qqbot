/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { segmentText } from "../src/segment.ts";
import { sanitize } from "../src/config.ts";

const join = (segments: string[]) => segments.join("");

test("中文句末标点是自然边界，且不丢字不改顺序", () => {
  const text = "你好。今天天气不错！要出去走走吗？我在楼下等你。";
  const segments = segmentText({ text, maxChars: 10, minChars: 2 });
  assert.ok(segments.length > 1);
  assert.equal(join(segments), text);
  assert.ok(segments.every((segment) => segment.length <= 10));
  assert.equal(segments[0], "你好。今天天气不错！");
  assert.ok(segments.slice(0, -1).every((segment) => /[。！？]$/.test(segment)));
});

test("连续换行不产生空白段，也不吞掉字符", () => {
  const text = "第一段\n\n\n第二段";
  const segments = segmentText({ text, maxChars: 4, minChars: 1 });
  assert.equal(join(segments), text);
  assert.ok(segments.every((segment) => segment.trim().length > 0));
  assert.equal(segments.length, 2);
});

test("超长段落按上限兜底拆分", () => {
  const text = "字".repeat(1000);
  const segments = segmentText({ text, maxChars: 100 });
  assert.equal(segments.length, 10);
  assert.ok(segments.every((segment) => segment.length === 100));
  assert.equal(join(segments), text);
});

test("空文本与纯空白不产生分段", () => {
  assert.deepEqual(segmentText({ text: "", maxChars: 100 }), []);
  assert.deepEqual(segmentText({ text: "   \n\t ", maxChars: 100 }), []);
});

test("自定义标点里的正则元字符只当普通字符", () => {
  const text = "甲[乙(丙\\丁";
  const segments = segmentText({ text, maxChars: 2, minChars: 1, delimiters: "[\\(\\^$.*+?)" });
  assert.equal(join(segments), text);
  assert.ok(segments.every((segment) => segment.length <= 2));
});

test("不会把代理对（emoji）切成两半", () => {
  const text = "😀".repeat(80);
  const segments = segmentText({ text, maxChars: 10 });
  assert.equal(join(segments), text);
  assert.ok(segments.every((segment) => !/[\uD800-\uDBFF]$/.test(segment)));
});

test("句子按容量合并，不是一句一条", () => {
  const text = "一。二。三。四。";
  const segments = segmentText({ text, maxChars: 4, minChars: 1 });
  assert.deepEqual(segments, ["一。二。", "三。四。"]);
});

test("分段配置收敛：非法值回退，关闭是默认", () => {
  const defaults = sanitize({});
  assert.equal(defaults.segmentEnabled, false);
  assert.equal(defaults.segmentMaxChars, 300);
  assert.equal(defaults.segmentIntervalMs, 400);
  const clamped = sanitize({
    segmentEnabled: true, segmentDirect: false, segmentGroup: true,
    segmentMaxChars: 1, segmentMinChars: 99999, segmentIntervalMs: -5,
    segmentDelimiters: "，、".repeat(40),
  });
  assert.equal(clamped.segmentEnabled, true);
  assert.equal(clamped.segmentDirect, false);
  assert.equal(clamped.segmentMaxChars, 50);
  assert.equal(clamped.segmentMinChars, 1000);
  assert.equal(clamped.segmentIntervalMs, 0);
  assert.ok(clamped.segmentDelimiters.length <= 40);
});

test("空行强制分段：短的两段不会因为没到上限就合成一条", () => {
  const text = "在看窗外 天黑得早 雪压着屋檐 一直没化\n\n你那边呢 吃过了没";
  const segments = segmentText({ text, maxChars: 300, minChars: 40 });
  assert.equal(join(segments), text);
  assert.equal(segments.length, 2);
  assert.ok(segments[0].endsWith("\n\n"));
  assert.equal(segments[1], "你那边呢 吃过了没");
});

test("单换行不是硬边界，仍按容量合并", () => {
  const text = "第一行内容\n第二行内容";
  const segments = segmentText({ text, maxChars: 300, minChars: 40 });
  assert.deepEqual(segments, [text]);
});

test("paragraphs: false 回到只按容量切分的旧行为", () => {
  const text = "在看窗外 天黑得早 雪压着屋檐 一直没化\n\n你那边呢 吃过了没";
  assert.deepEqual(segmentText({ text, maxChars: 300, minChars: 40, paragraphs: false }), [text]);
});

test("连续空行只算一个段落边界，不产生空白段", () => {
  const text = "甲\n\n\n乙";
  const segments = segmentText({ text, maxChars: 300, minChars: 40 });
  assert.equal(join(segments), text);
  assert.equal(segments.length, 2);
  assert.ok(segments.every((segment) => segment.trim().length > 0));
});

test("Windows 换行同样按空行分段", () => {
  const text = "第一段\r\n\r\n第二段";
  const segments = segmentText({ text, maxChars: 300, minChars: 40 });
  assert.equal(join(segments), text);
  assert.equal(segments.length, 2);
});

test("段落内部仍然遵守单段上限", () => {
  const text = "字".repeat(600) + "\n\n" + "另一段";
  const segments = segmentText({ text, maxChars: 100, minChars: 40 });
  assert.equal(join(segments), text);
  assert.ok(segments.length > 2);
  assert.ok(segments.every((segment) => segment.length <= 100));
  // 前一段正好占满上限时，空行会留在下一段开头；只要不丢字即可。
  assert.equal(segments[segments.length - 1].trim(), "另一段");
});

test("插话默认关闭，可显式开启，合并窗口有上下限", () => {
  assert.equal(sanitize({}).interject, false);
  assert.equal(sanitize({ interject: true }).interject, true);
  assert.equal(sanitize({}).interjectWindowMs, 600);
  assert.equal(sanitize({ interjectWindowMs: 0 }).interjectWindowMs, 0);
  assert.equal(sanitize({ interjectWindowMs: 99999 }).interjectWindowMs, 3000);
  assert.equal(sanitize({ interjectWindowMs: -5 }).interjectWindowMs, 0);
});

test("空行分段默认开启，可显式关闭", () => {
  const defaults = sanitize({});
  assert.equal(defaults.segmentParagraphs, true);
  assert.equal(sanitize({ segmentParagraphs: false }).segmentParagraphs, false);
});

