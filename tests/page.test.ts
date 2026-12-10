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
