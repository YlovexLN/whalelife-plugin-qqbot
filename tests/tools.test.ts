/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerTools } from "../src/tools.ts";

function harness() {
  const tools = new Map<string, any>();
  const calls: any[] = [];
  const ctx: any = {
    tools: { register(tool: any) { tools.set(tool.name, tool); return () => {}; } },
  };
  const bot = {
    status: () => ({ ok: true }),
    sendText: async (peer: string, text: string, options?: any) => { calls.push({ kind: "text", peer, text, options }); },
    sendImage: async (peer: string, source: any) => { calls.push({ kind: "image", peer, source }); },
  };
  registerTools(ctx, bot as any);
  return { tools, calls };
}

test("qqbot_send_image 支持 url、path 与 file_data 三种来源", async () => {
  const h = harness();
  const tool = h.tools.get("qqbot_send_image");
  assert.equal(await tool.run({ peer: "c2c:U1", url: "https://example.com/a.png" }), "已发送");
  assert.equal(await tool.run({ peer: "c2c:U1", path: "/tmp/a.png" }), "已发送");
  assert.equal(await tool.run({ peer: "c2c:U1", file_data: "aGVsbG8=", file_name: "a.txt", file_type: 4 }), "已发送");
  assert.deepEqual(h.calls.map((call) => call.source), [
    { url: "https://example.com/a.png" },
    { path: "/tmp/a.png" },
    { data: "aGVsbG8=", name: "a.txt", fileType: 4 },
  ]);
});

test("qqbot_send_image 拒绝缺少来源、多个来源与非 http(s) 地址", async () => {
  const h = harness();
  const tool = h.tools.get("qqbot_send_image");
  assert.match(await tool.run({ peer: "c2c:U1" }), /缺少/);
  assert.match(await tool.run({ peer: "c2c:U1", url: "https://a/x.png", path: "/tmp/a.png" }), /只能填一个/);
  assert.match(await tool.run({ peer: "c2c:U1", url: "ftp://a/x.png" }), /http/);
  assert.equal(h.calls.length, 0);
});
