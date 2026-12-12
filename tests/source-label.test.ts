/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { stripSourceLabels } from "../src/source-label.ts";

const LABEL = '【历史来源 {"plugin":"qqbot","channel":"qqbot","platform":"QQ 官方机器人"}；消息时间 2026-12-13 00:50 UTC+8】';

test("整行的历史来源标注会被去掉，正文原样保留", () => {
  assert.equal(stripSourceLabels(LABEL + "\n来了 别急"), "来了 别急");
});

test("正文中间的标注行同样去掉", () => {
  assert.equal(stripSourceLabels("第一段\n" + LABEL + "\n第二段"), "第一段\n第二段");
});

test("只有标注时返回空串", () => {
  assert.equal(stripSourceLabels(LABEL), "");
  assert.equal(stripSourceLabels(LABEL + "\n"), "");
});

test("正文里提到但不独占一行时不误伤", () => {
  const text = "你说的 " + LABEL + " 就是这个格式";
  assert.equal(stripSourceLabels(text), text);
  assert.equal(stripSourceLabels("【历史来源讨论】这是正文"), "【历史来源讨论】这是正文");
});

test("标注和正文挤在同一行时只削掉开头这一段", () => {
  assert.equal(stripSourceLabels(LABEL + "来了"), "来了");
});

test("标注后面还有正文时只削掉标注本身", () => {
  assert.equal(stripSourceLabels("【历史来源 某条】他说【这样】"), "他说【这样】");
});

test("CRLF 换行同样处理", () => {
  assert.equal(stripSourceLabels(LABEL + "\r\n来了"), "来了");
});

test("没有标注的文本原样返回", () => {
  assert.equal(stripSourceLabels("普通回复"), "普通回复");
  assert.equal(stripSourceLabels(""), "");
});
