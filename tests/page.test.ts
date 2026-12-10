/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerSettingsPage } from "../src/page.ts";
import { DEFAULTS } from "../src/config.ts";

function harness(overrides: Record<string, unknown> = {}) {
  const pages: any[] = [];
  const apis: any[] = [];
  const ctx: any = {
    web: {
      page(path: string, handler: any, entry: any) { pages.push({ path, handler, entry }); return () => {}; },
      api(path: string, handler: any) { apis.push({ path, handler }); return () => {}; },
    },
  };
  const settings = { ...DEFAULTS, appId: "APP123", appSecret: "SECRET-VALUE", ...overrides };
  const bot = {
    settings,
    status: () => ({ gateway: "online", detail: "", received: 1, replied: 1, failed: 0, intents: 33554432, events: [] }),
    update: async (next: unknown) => { Object.assign(settings, next); return settings; },
  };
  registerSettingsPage(ctx, bot);
  return { pages, apis, settings };
}

function response() {
  const state: any = { status: 0, headers: {}, body: "" };
  return {
    state,
    writeHead(status: number, headers: any) { state.status = status; state.headers = headers; },
    end(body: string) { state.body = body; },
  };
}

test("设置页注册为 settings 入口且不泄露 AppSecret", () => {
  const h = harness();
  assert.equal(h.pages[0].entry.settings, true);
  assert.equal(h.pages[0].entry.title, "QQ 官方机器人");
  const res = response();
  h.pages[0].handler({}, res);
  assert.equal(res.state.status, 200);
  assert.match(res.state.body, /APP123/);
  assert.equal(res.state.body.includes("SECRET-VALUE"), false);
  assert.match(res.state.body, /已保存（留空则保持不变）/);
});

test("设置页内联脚本能被浏览器解析（字符串里的换行必须转义）", () => {
  const h = harness();
  const res = response();
  h.pages[0].handler({}, res);
  const script = res.state.body.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(script, "设置页应包含内联脚本");
  // 脚本里出现未转义的换行会直接让整段 <script> 语法错误，页面所有按钮随之失效。
  assert.doesNotThrow(() => new Function(script![1]));
  assert.ok(script![1].includes("value.split('\\n')"), "换行符必须写成 \\n 两个字符，不能是真实换行");
});

test("状态接口返回事件表与连接状态", async () => {
  const h = harness();
  const handler = h.apis.find((item) => item.path.endsWith("/api/status"))!.handler;
  const res = response();
  await handler({}, res);
  const payload = JSON.parse(res.state.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.status.label, "已连接");
});

test("保存接口在 AppSecret 留空时保留原值", async () => {
  const h = harness();
  const handler = h.apis.find((item) => item.path.endsWith("/api/settings"))!.handler;
  const body = JSON.stringify({ appId: "APP999", appSecret: "", direct: false });
  const req = { async *[Symbol.asyncIterator]() { yield Buffer.from(body); } };
  const res = response();
  await handler(req, res);
  const payload = JSON.parse(res.state.body);
  assert.equal(payload.ok, true);
  assert.equal(h.settings.appSecret, "SECRET-VALUE");
  assert.equal(h.settings.appId, "APP999");
  assert.equal(h.settings.direct, false);
});

test("保存后轮询到已连接，不再停在「正在重连」（页面脚本行为）", async () => {
  const h = harness();
  const res = response();
  h.pages[0].handler({}, res);
  const script = res.state.body.match(/<script>([\s\S]*)<\/script>/)![1];
  const el = (id: string) => ({ id, textContent: "", innerHTML: "", className: "", value: "", checked: false, disabled: false, onclick: null, onsubmit: null });
  const nodes: Record<string, any> = {};
  const document = { getElementById: (id: string) => (nodes[id] ??= el(id)) };
  const connecting = { gateway: "connecting", detail: "", received: 2, replied: 2, failed: 0, intents: 33554432, events: [], label: "连接中", eventsHtml: "<p></p>" };
  const online = { ...connecting, gateway: "online", label: "已连接" };
  const fetch = async (path: string) => ({
    json: async () => path.endsWith("/api/settings")
      ? { ok: true, status: connecting }
      : { ok: true, status: online },
  });
  // 轮询用 setTimeout 间隔，测试里同步执行，避免真的等待。
  new Function("document", "fetch", "setInterval", "setTimeout", script)(document, fetch, () => 0, (fn: () => void) => { fn(); return 0; });
  await nodes.form.onsubmit({ preventDefault() {} });
  assert.equal(nodes.gw.textContent, "已连接", "轮询后状态应更新为已连接");
  assert.equal(nodes.saveResult.textContent, "已保存，已连接。", "重连完成后不应继续显示「正在重连」");
  assert.equal(nodes.appSecret.value, "", "保存成功后应清空密码框");
  assert.match(nodes.updated.textContent, /^更新于 /, "页面应显示最后更新时间，刷新才有可见反馈");
  await nodes.refresh.onclick();
  assert.equal(nodes.refreshResult.className, "ok", "点刷新后应有绿色提示");
  assert.match(nodes.refreshResult.textContent, /^状态已刷新：已连接 · 收到 2 条/);
});

test("保存后连接失败会说明原因，而不是一直显示正在重连", async () => {
  const h = harness();
  const res = response();
  h.pages[0].handler({}, res);
  const script = res.state.body.match(/<script>([\s\S]*)<\/script>/)![1];
  const el = (id: string) => ({ id, textContent: "", innerHTML: "", className: "", value: "", checked: false, disabled: false, onclick: null, onsubmit: null });
  const nodes: Record<string, any> = {};
  const document = { getElementById: (id: string) => (nodes[id] ??= el(id)) };
  const failed = { gateway: "error", detail: "凭证无效", received: 0, replied: 0, failed: 0, intents: 0, events: [], label: "错误", eventsHtml: "<p></p>", lastError: "凭证无效" };
  const fetch = async () => ({ json: async () => ({ ok: true, status: failed }) });
  new Function("document", "fetch", "setInterval", "setTimeout", script)(document, fetch, () => 0, (fn: () => void) => { fn(); return 0; });
  await nodes.form.onsubmit({ preventDefault() {} });
  assert.equal(nodes.saveResult.className, "bad");
  assert.match(nodes.saveResult.textContent, /连接失败：凭证无效/);
});

test("设置页包含分段配置与上次发送回执", () => {
  const h = harness();
  const res = response();
  h.pages[0].handler({}, res);
  assert.match(res.state.body, /id="segmentEnabled"/);
  assert.match(res.state.body, /id="segmentDirect"/);
  assert.match(res.state.body, /id="segmentGroup"/);
  assert.match(res.state.body, /id="segmentMaxChars"/);
  assert.match(res.state.body, /id="segmentMinChars"/);
  assert.match(res.state.body, /id="segmentDelimiters"/);
  assert.match(res.state.body, /id="segmentIntervalMs"/);
  assert.match(res.state.body, /还没有发送记录/);
});
