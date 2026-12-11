/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Inbound, sniffImage, IMAGE_LIMIT_BYTES } from "../src/inbound.ts";
import { DEFAULTS, type Settings } from "../src/config.ts";
import { directPeer, groupPeer } from "../src/outbound.ts";

function png(size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

function harness(options: { settings?: Partial<Settings>; image?: Uint8Array | null } = {}) {
  const received: any[] = [];
  const settings: Settings = { ...DEFAULTS, ...options.settings };
  const inbound = new Inbound({
    settings: () => settings,
    receive: async (message) => { received.push(message); },
    peerOf: (incoming) => incoming.kind === "direct"
      ? directPeer(incoming.userId)
      : settings.groupSession === "group"
        ? groupPeer(incoming.groupId)
        : groupPeer(incoming.groupId, incoming.userId),
    download: async () => (options.image === undefined ? png() : options.image),
  });
  return { inbound, received };
}

test("单聊事件进入主干并带昵称", async () => {
  const h = harness();
  const ok = await h.inbound.accept("C2C_MESSAGE_CREATE", {
    id: "M1", content: "你好", author: { user_openid: "U1", username: "小明" },
  });
  assert.equal(ok, true);
  assert.equal(h.received[0].peer, "c2c:U1");
  assert.equal(h.received[0].sender, "U1");
  assert.equal(h.received[0].senderProfile.nickname, "小明");
  assert.equal(h.received[0].messageId, "M1");
});

test("群聊默认每位成员独立会话，可以切成整群共享", async () => {
  const memberMode = harness();
  await memberMode.inbound.accept("GROUP_AT_MESSAGE_CREATE", { id: "M2", content: "hi", group_openid: "G1", author: { member_openid: "U2" } });
  assert.equal(memberMode.received[0].peer, "group:G1:U2");

  const groupMode = harness({ settings: { groupSession: "group" } });
  await groupMode.inbound.accept("GROUP_AT_MESSAGE_CREATE", { id: "M3", content: "hi", group_openid: "G1", author: { member_openid: "U2" } });
  assert.equal(groupMode.received[0].peer, "group:G1");
});

test("白名单之外的来源被忽略", async () => {
  const users = harness({ settings: { allowUsers: ["U-OK"] } });
  assert.equal(await users.inbound.accept("C2C_MESSAGE_CREATE", { id: "M4", content: "x", author: { user_openid: "U-X" } }), false);
  assert.equal(users.received.length, 0);

  const groups = harness({ settings: { allowGroups: ["G1"] } });
  assert.equal(await groups.inbound.accept("GROUP_AT_MESSAGE_CREATE", { id: "M5", content: "x", group_openid: "G2", author: { member_openid: "U1" } }), false);
  assert.equal(groups.received.length, 0);
});

test("关闭群聊订阅后不再接收群消息", async () => {
  const h = harness({ settings: { group: false } });
  assert.equal(await h.inbound.accept("GROUP_AT_MESSAGE_CREATE", { id: "M6", content: "x", group_openid: "G1", author: { member_openid: "U1" } }), false);
});

test("重复推送的事件只处理一次", async () => {
  const h = harness();
  const payload = { id: "M7", content: "x", author: { user_openid: "U1" } };
  assert.equal(await h.inbound.accept("C2C_MESSAGE_CREATE", payload), true);
  assert.equal(await h.inbound.accept("C2C_MESSAGE_CREATE", payload), false);
  assert.equal(h.received.length, 1);
});

test("图片按魔数识别并传给主干", async () => {
  const h = harness();
  await h.inbound.accept("C2C_MESSAGE_CREATE", {
    id: "M8", content: "", author: { user_openid: "U1" },
    attachments: [{ url: "https://x/a.png", content_type: "image/png", size: 32 }],
  });
  assert.equal(h.received[0].images.length, 1);
  assert.equal(h.received[0].images[0].mimeType, "image/png");
});

test("超过 4 MiB 或不是 PNG/JPEG/WebP 的纯图片消息不交给主干", async () => {
  const tooBig = harness({ image: png(IMAGE_LIMIT_BYTES + 1) });
  assert.equal(await tooBig.inbound.accept("C2C_MESSAGE_CREATE", {
    id: "M9", content: "", author: { user_openid: "U1" }, attachments: [{ url: "https://x/a.png", content_type: "image/png" }],
  }), false);
  assert.equal(tooBig.received.length, 0);

  const gif = harness({ image: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]) });
  assert.equal(await gif.inbound.accept("C2C_MESSAGE_CREATE", {
    id: "M10", content: "", author: { user_openid: "U1" }, attachments: [{ url: "https://x/a.gif", content_type: "image/gif" }],
  }), false);
  assert.equal(gif.received.length, 0);
});

test("附件被丢弃但正文存在时照常交给主干", async () => {
  const h = harness({ image: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]) });
  assert.equal(await h.inbound.accept("C2C_MESSAGE_CREATE", {
    id: "M11", content: "看这个", author: { user_openid: "U1" }, attachments: [{ url: "https://x/a.gif", content_type: "image/gif" }],
  }), true);
  assert.equal(h.received[0].images, undefined);
  assert.equal(h.received[0].text, "看这个");
});

test("魔数识别三种允许的格式", () => {
  assert.equal(sniffImage(png()), "image/png");
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), "image/webp");
  assert.equal(sniffImage(new Uint8Array([1, 2, 3])), null);
});
