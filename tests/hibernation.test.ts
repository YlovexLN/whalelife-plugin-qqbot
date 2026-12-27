/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apply } from "../index.ts";
import { DEFAULTS, sanitize } from "../src/config.ts";
import { registerSettingsPage } from "../src/page.ts";

type Handler = (req: any, res: any) => Promise<void> | void;

function jsonResponse(body: unknown): any {
  const text = JSON.stringify(body);
  return { status: 200, ok: true, headers: { get: () => null }, text: async () => text, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
}

function hibernationHost(overrides: Record<string, unknown> = {}) {
  const controller = new AbortController();
  const events: string[] = [];
  const pages = new Map<string, { handler: Handler; entry: any }>();
  const apis = new Map<string, Handler>();
  const tools = new Map<string, any>();
  const toolOrder: string[] = [];
  let toolRegisters = 0, effectCalls = 0, provideCalls = 0, channelsAccessed = 0;
  const config = { appId: "APP1", appSecret: "SECRET", hibernationCompatible: true, ...overrides };
  const ctx: any = {
    apiVersion: "1.0.0",
    logger: { info() {}, warn() {}, error() {} },
    signal: controller.signal,
    config: {
      async read(file?: string) {
        events.push("config.read:" + (file ?? "config.json"));
        return file === undefined || file === "config.json" ? config : {};
      },
      async save() { events.push("config.save"); throw new Error("休眠模式初始化不应写配置"); },
    },
    get channels() { channelsAccessed += 1; throw new Error("休眠模式不应访问 ctx.channels"); },
    web: {
      page(path: string, handler: Handler, entry?: any) { events.push("page:" + path); pages.set(path, { handler, entry }); return () => pages.delete(path); },
      api(path: string, handler: Handler) { events.push("api:" + path); apis.set(path, handler); return () => apis.delete(path); },
    },
    tools: {
      register(tool: any) { toolRegisters += 1; toolOrder.push(tool.name); events.push("tool:" + tool.name); tools.set(tool.name, tool); return () => tools.delete(tool.name); },
    },
    provide() { provideCalls += 1; throw new Error("休眠模式不应调用 ctx.provide"); },
    effect(fn: () => any) { effectCalls += 1; return fn(); },
    modelPresets: { register() { throw new Error("休眠模式不应注册模型预设"); } },
    models: { get list() { throw new Error("休眠模式不应访问 ctx.models"); } },
  };
  return {
    controller, ctx, pages, apis, tools, toolOrder, events,
    get toolRegisters() { return toolRegisters; },
    get effectCalls() { return effectCalls; },
    get provideCalls() { return provideCalls; },
    get channelsAccessed() { return channelsAccessed; },
  };
}

test("plugin.yaml 声明 hibernation: true 且 depends 只保留 web", () => {
  const manifest = readFileSync(new URL("../plugin.yaml", import.meta.url), "utf8");
  assert.match(manifest, /^hibernation: true$/mu);
  assert.match(manifest, /^depends: \[web\]$/mu);
});

test("hibernationCompatible 默认关闭、旧配置兼容、非布尔值回退 false", () => {
  assert.equal(DEFAULTS.hibernationCompatible, false);
  assert.equal(sanitize({}).hibernationCompatible, false);
  assert.equal(sanitize({ appId: "A", appSecret: "S" }).hibernationCompatible, false);
  assert.equal(sanitize({ hibernationCompatible: true }).hibernationCompatible, true);
  assert.equal(sanitize({ hibernationCompatible: "yes" }).hibernationCompatible, false);
  assert.equal(sanitize({ hibernationCompatible: 1 }).hibernationCompatible, false);
});

test("休眠兼容模式只注册静态工具与只读 GET 页面，不触碰被 pin 的能力", async () => {
  const host = hibernationHost();
  await apply(host.ctx);
  assert.equal(host.effectCalls, 0, "不得调用 ctx.effect");
  assert.equal(host.provideCalls, 0, "不得调用 ctx.provide");
  assert.equal(host.channelsAccessed, 0, "不得访问 ctx.channels");
  assert.equal(host.apis.size, 0, "不得注册 POST 接口");
  assert.deepEqual([...host.pages.keys()], ["/plugins/qqbot/settings"]);
  assert.deepEqual(host.pages.get("/plugins/qqbot/settings")!.entry, { title: "QQ 官方机器人", settings: true, navigation: true });
  assert.deepEqual(host.toolOrder, ["qqbot_send", "qqbot_send_image", "qqbot_status"]);
  assert.equal(host.toolRegisters, 3, "只注册一次，不得动态注册");
  assert.deepEqual(host.events.slice(0, 5), [
    "config.read:config.json",
    "tool:qqbot_send",
    "tool:qqbot_send_image",
    "tool:qqbot_status",
    "page:/plugins/qqbot/settings",
  ]);
  assert.equal(host.events.includes("config.save"), false);
  host.controller.abort();
});

test("休眠模式两次 apply 的入口顺序与元数据完全一致（唤醒可复用）", async () => {
  const a = hibernationHost();
  const b = hibernationHost();
  await apply(a.ctx);
  await apply(b.ctx);
  const metadata = (h: ReturnType<typeof hibernationHost>) => h.toolOrder.map((name) => {
    const { run, ...rest } = h.tools.get(name);
    void run;
    return rest;
  });
  assert.deepEqual(metadata(a), metadata(b));
  assert.deepEqual(
    [...a.pages.entries()].map(([path, value]) => [path, value.entry]),
    [...b.pages.entries()].map(([path, value]) => [path, value.entry]),
  );
  a.controller.abort();
  b.controller.abort();
});

test("休眠模式工具首次调用才发 HTTP 请求，无效输入与网络异常返回文本不抛宿主", async (t) => {
  const host = hibernationHost();
  const calls: Array<{ url: string; body: any }> = [];
  const originalFetch = globalThis.fetch;
  let mode: "ok" | "fail" = "ok";
  globalThis.fetch = (async (url: string, init?: any) => {
    const target = String(url);
    calls.push({ url: target, body: init?.body ? JSON.parse(init.body) : undefined });
    if (mode === "fail") throw new Error("网络不可达");
    if (target.endsWith("/app/getAppAccessToken")) return jsonResponse({ access_token: "T", expires_in: "7200" });
    if (target.includes("/files")) return jsonResponse({ file_info: "FI1" });
    return jsonResponse({ id: "MSG1" });
  }) as any;
  t.after(() => { globalThis.fetch = originalFetch; host.controller.abort(); });
  await apply(host.ctx);
  assert.equal(calls.length, 0, "apply 期间不得发起网络请求");
  const send = host.tools.get("qqbot_send");
  const image = host.tools.get("qqbot_send_image");
  const status = host.tools.get("qqbot_status");
  assert.equal(await send.run({ peer: "c2c:U1", text: "你好" }), "已发送");
  assert.ok(calls.some((call) => call.url.includes("/v2/users/U1/messages")));
  assert.equal(await image.run({ peer: "c2c:U1", url: "https://example.com/a.png" }), "已发送");
  assert.ok(calls.some((call) => call.url.includes("/v2/users/U1/files")));
  const beforeInvalid = calls.length;
  assert.equal(await send.run({ peer: "c2c:U1", text: "  " }), "缺少 text");
  assert.match(await image.run({ peer: "c2c:U1" }), /缺少 url、path 或 file_data/);
  assert.equal(calls.length, beforeInvalid, "无效输入不触发网络请求");
  const info: any = await status.run({});
  assert.equal(info.gateway, "idle");
  assert.equal(info.configured, true);
  assert.equal(info.account, "APP1");
  assert.match(info.detail, /休眠兼容模式/);
  mode = "fail";
  assert.match(await send.run({ peer: "c2c:U1", text: "你好" }), /^发送失败：/);
});

test("ctx.signal abort 触发清理并中止在途发送", async (t) => {
  const host = hibernationHost();
  const originalFetch = globalThis.fetch;
  let aborted = false;
  globalThis.fetch = (async (url: string, init?: any) => {
    const target = String(url);
    if (target.endsWith("/app/getAppAccessToken")) return jsonResponse({ access_token: "T", expires_in: "7200" });
    return await new Promise((_resolve, reject) => {
      const signal: AbortSignal | undefined = init?.signal;
      const stop = () => { aborted = true; reject(new Error("发送已取消")); };
      if (signal?.aborted) { stop(); return; }
      signal?.addEventListener("abort", stop, { once: true });
    });
  }) as any;
  t.after(() => { globalThis.fetch = originalFetch; });
  await apply(host.ctx);
  const pending = host.tools.get("qqbot_send").run({ peer: "c2c:U1", text: "你好" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  host.controller.abort();
  const result = await pending;
  assert.equal(aborted, true);
  assert.match(result, /^发送失败：/);
});

test("休眠模式设置页只读：提示当前模式、禁用动作且不含 POST 接口", async () => {
  const host = hibernationHost();
  await apply(host.ctx);
  const page = host.pages.get("/plugins/qqbot/settings")!;
  let status = 0;
  let body = "";
  const res = { writeHead(code: number) { status = code; }, end(value: string) { body = value; } };
  await page.handler({ method: "GET" }, res);
  assert.equal(status, 200);
  assert.match(body, /休眠兼容模式已开启/);
  assert.match(body, /id="sleepNotice"/);
  assert.match(body, /id="hibernationCompatible"[^>]*checked[^>]*disabled/);
  assert.match(body, /id="save"[^>]*disabled/);
  assert.equal(body.includes("/plugins/qqbot/api/"), false, "只读页面不得引用 POST 接口");
  assert.equal(body.includes("fetch("), false, "只读页面不发起请求");
  const postRes = { writeHead(code: number) { status = code; }, end() {} };
  await page.handler({ method: "POST" }, postRes);
  assert.equal(status, 405);
  host.controller.abort();
});

test("默认模式设置页含休眠兼容模式开关，勾选保存后提示重载插件", async () => {
  const pages: any[] = [];
  const apis: any[] = [];
  const ctx: any = {
    web: {
      page(path: string, handler: any, entry: any) { pages.push({ path, handler, entry }); return () => {}; },
      api(path: string, handler: any) { apis.push({ path, handler }); return () => {}; },
    },
  };
  const settings: any = { ...DEFAULTS, appId: "APP1", appSecret: "S", hibernationCompatible: false };
  const bot: any = {
    settings,
    status: () => ({ gateway: "online", detail: "", received: 0, replied: 0, failed: 0, intents: 0, events: [], lastDelivery: null }),
    update: async (next: unknown) => { Object.assign(settings, next); return settings; },
  };
  registerSettingsPage(ctx, bot);
  assert.equal(apis.length, 3, "默认模式保留 3 个 POST 接口");
  let body = "";
  await pages[0].handler({}, { writeHead() {}, end(value: string) { body = value; } });
  assert.match(body, /id="hibernationCompatible"/);
  assert.equal(/id="hibernationCompatible"[^>]*disabled/.test(body), false);
  const script = body.match(/<script>([\s\S]*)<\/script>/)![1];
  const el = (id: string) => ({ id, textContent: "", innerHTML: "", className: "", value: "", checked: false, disabled: false, onclick: null, onsubmit: null });
  const nodes: Record<string, any> = {};
  const document = { getElementById: (id: string) => (nodes[id] ??= el(id)) };
  const status = { gateway: "online", detail: "", received: 0, replied: 0, failed: 0, intents: 0, events: [], label: "已连接", eventsHtml: "<p></p>", deliveryText: "x", pendingText: "" };
  const fetch = async (path: string) => ({
    json: async () => path.endsWith("/api/settings")
      ? { ok: true, settings: { ...DEFAULTS, hibernationCompatible: true }, status }
      : { ok: true, status },
  });
  new Function("document", "fetch", "setInterval", "setTimeout", script)(document, fetch, () => 0, (fn: () => void) => { fn(); return 0; });
  document.getElementById("hibernationCompatible").checked = true;
  await nodes.form.onsubmit({ preventDefault() {} });
  assert.match(nodes.saveResult.textContent, /休眠兼容模式将在重载插件后生效/);
});
