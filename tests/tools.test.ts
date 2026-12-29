/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerTools } from "../src/tools.ts";
import { prepareMediaUpload, LOCAL_MEDIA_LIMIT_BYTES } from "../src/media.ts";

function harness(options: { realValidation?: boolean } = {}) {
  const tools = new Map<string, any>();
  const calls: any[] = [];
  const ctx: any = {
    tools: { register(tool: any) { tools.set(tool.name, tool); return () => {}; } },
  };
  const bot = {
    status: () => ({ ok: true }),
    sendText: async (peer: string, text: string, options?: any) => { calls.push({ kind: "text", peer, text, options }); },
    sendImage: async (peer: string, source: any) => {
      if (options.realValidation) await prepareMediaUpload(source);
      calls.push({ kind: "image", peer, source });
    },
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

test("无效输入返回中文错误且不抛异常，随后合法发送仍成功", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qqbot-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const huge = join(root, "huge.bin");
  await writeFile(huge, new Uint8Array(LOCAL_MEDIA_LIMIT_BYTES + 1));
  const h = harness({ realValidation: true });
  const tool = h.tools.get("qqbot_send_image");
  const invalid = [
    { peer: "c2c:U1", path: join(root, "missing.png") },
    { peer: "c2c:U1", path: root },
    { peer: "c2c:U1", path: huge },
    { peer: "c2c:U1", file_data: "%%%" },
  ];
  for (const args of invalid) {
    const result = await tool.run(args);
    assert.equal(typeof result, "string");
    assert.match(result, /发送失败：/);
  }
  assert.equal(h.calls.length, 0);
  // 紧随其后的合法发送仍成功
  assert.equal(await tool.run({ peer: "c2c:U1", url: "https://example.com/ok.png" }), "已发送");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].kind, "image");
});

test("qqbot_send 的发送异常也返回文本而非抛出", async () => {
  const tools = new Map<string, any>();
  const ctx: any = { tools: { register(tool: any) { tools.set(tool.name, tool); return () => {}; } } };
  const bot = {
    status: () => ({}),
    sendText: async () => { throw new Error("被动回复窗口已结束"); },
    sendImage: async () => {},
  };
  registerTools(ctx, bot as any);
  const result = await tools.get("qqbot_send").run({ peer: "c2c:U1", text: "hi" });
  assert.equal(result, "发送失败：被动回复窗口已结束");
});

test("qqbot_send 不强制单条：是否分段交给插件设置决定", async () => {
  const h = harness();
  assert.equal(await h.tools.get("qqbot_send").run({ peer: "c2c:U1", text: "第一段\n\n第二段" }), "已发送");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].kind, "text");
  assert.notEqual(h.calls[0].options?.segment, false);
});
