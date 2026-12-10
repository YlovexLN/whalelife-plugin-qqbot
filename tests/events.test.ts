/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Dedupe, intentsFor, normalize, INTENT_GROUP_AND_C2C } from "../src/events.ts";

test("单聊事件归一化取 user_openid", () => {
  const incoming = normalize("C2C_MESSAGE_CREATE", {
    id: "M1", content: "你好", author: { user_openid: "U1", username: "小明" }, timestamp: "t",
    attachments: [{ url: "https://x/1.png", content_type: "image/png", size: 10 }],
  });
  assert.ok(incoming);
  assert.equal(incoming.kind, "direct");
  assert.equal(incoming.userId, "U1");
  assert.equal(incoming.eventId, "M1");
  assert.equal(incoming.text, "你好");
  assert.equal(incoming.attachments.length, 1);
});

test("群事件归一化要求 group_openid 与 member_openid", () => {
  const ok = normalize("GROUP_AT_MESSAGE_CREATE", {
    id: "M2", content: "在吗", group_openid: "G1",
    author: { member_openid: "U2", username: "小红", member_nickname: "群昵称" },
  });
  assert.ok(ok);
  assert.equal(ok.kind, "group");
  assert.equal(ok.groupId, "G1");
  assert.equal(ok.nickname, "群昵称");
  assert.equal(normalize("GROUP_AT_MESSAGE_CREATE", { id: "M3", author: { member_openid: "U2" } }), null);
});

test("不认识的事件与缺失关键字段返回 null", () => {
  assert.equal(normalize("GUILD_CREATE", {}), null);
  assert.equal(normalize("C2C_MESSAGE_CREATE", { id: "M4" }), null);
});

test("去重只放行第一次出现的事件", () => {
  const dedupe = new Dedupe(3);
  assert.equal(dedupe.first("a"), true);
  assert.equal(dedupe.first("a"), false);
  assert.equal(dedupe.first("b"), true);
  assert.equal(dedupe.first("c"), true);
  assert.equal(dedupe.first("d"), true);
  assert.ok(dedupe.size <= 3);
});

test("intents 只在开启单聊或群聊时置位", () => {
  assert.equal(intentsFor({ direct: true, group: false }), INTENT_GROUP_AND_C2C);
  assert.equal(intentsFor({ direct: false, group: true }), INTENT_GROUP_AND_C2C);
  assert.equal(intentsFor({ direct: false, group: false }), 0);
  assert.equal(INTENT_GROUP_AND_C2C, 33554432);
});
