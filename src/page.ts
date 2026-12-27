/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { sanitize, redacted, type Settings } from "./config.ts";
import { intentsFor } from "./events.ts";
import { Api } from "./api.ts";
import { TokenSource } from "./auth.ts";
import { Gateway } from "./gateway.ts";
import type { PluginContext } from "./context.ts";

const BASE = "/plugins/qqbot/";


function json(res: any, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

async function readBody(req: any): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("请求体过大");
    chunks.push(Buffer.from(chunk));
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("请求体不是合法 JSON"); }
}

/** 用一次性连接验证 AppID/AppSecret 与 intents 权限：拿到 READY 就算通过。 */
export async function testConnection(settings: Settings, options: { fetch?: any; makeSocket?: any; timers?: any } = {}): Promise<{ ok: boolean; detail: string }> {
  const tokens = new TokenSource({
    appId: settings.appId,
    appSecret: settings.appSecret,
    fetch: options.fetch,
    timeoutMs: settings.requestTimeoutMs,
  });
  try { await tokens.get(true); }
  catch (error: any) { return { ok: false, detail: "获取 access_token 失败：" + String(error?.message ?? error) }; }
  const api = new Api({ tokens, fetch: options.fetch });
  return await new Promise((resolve) => {
    let settled = false;
    let gateway: Gateway;
    let timer: any;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { gateway.stop(); } catch { /* 已停止 */ }
      resolve({ ok, detail });
    };
    gateway = new Gateway({
      api,
      token: () => tokens.get(),
      intents: intentsFor(settings),
      makeSocket: options.makeSocket,
      timers: options.timers,
      reconnectMaxMs: 2000,
      onStatus: (status, detail) => {
        if (status === "online") finish(true, "连接成功：凭证有效，intents 已通过鉴权");
        else if (status === "error") finish(false, detail || "连接失败");
      },
    });
    timer = setTimeout(() => finish(false, "连接超时：10 秒内没有拿到 READY"), 10000);
    void gateway.start().catch((error: any) => finish(false, String(error?.message ?? error)));
  });
}

/** 页面渲染与文案格式化的模板较大，首次访问页面/状态接口时才加载并缓存模块。 */
type PageTemplate = typeof import("./page-template.ts");
let cachedTemplate: Promise<PageTemplate> | undefined;
function loadTemplate(): Promise<PageTemplate> {
  cachedTemplate ??= import("./page-template.ts");
  return cachedTemplate;
}

export function registerSettingsPage(ctx: PluginContext, bot: {
  settings: Settings;
  status(): any;
  update(next: unknown): Promise<Settings>;
  pendingDeliveries?(): Promise<unknown[]>;
}, options: { readOnly?: boolean } = {}): void {
  const pendingCount = async (): Promise<number> => {
    try { return (await bot.pendingDeliveries?.() ?? []).length; }
    catch { return 0; }
  };

  if (options.readOnly) {
    // 休眠兼容模式：只注册只读 GET 设置页，不注册任何 POST 接口（ctx.web.api 会被宿主 pin 为常驻）。
    ctx.web.page(BASE + "settings", async (req: any, res: any) => {
      if (req?.method && req.method !== "GET") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("只读页面只支持 GET");
        return;
      }
      const template = await loadTemplate();
      const status = { ...bot.status(), pendingCount: await pendingCount() };
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(template.html(bot.settings, status, { readOnly: true }));
    }, { title: "QQ 官方机器人", settings: true, navigation: true });
    return;
  }

  ctx.web.page(BASE + "settings", async (_req: any, res: any) => {
    const template = await loadTemplate();
    const status = { ...bot.status(), pendingCount: await pendingCount() };
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(template.html(bot.settings, status));
  }, { title: "QQ 官方机器人", settings: true, navigation: true });

  ctx.web.api(BASE + "api/status", async (_req: any, res: any) => {
    const template = await loadTemplate();
    const status = bot.status();
    json(res, 200, { ok: true, status: {
      ...status, label: template.statusText(status), deliveryText: template.deliveryText(status.lastDelivery),
      pendingText: template.pendingText(await pendingCount()), eventsHtml: template.eventsTable(status),
    } });
  });

  ctx.web.api(BASE + "api/settings", async (req: any, res: any) => {
    try {
      const body = await readBody(req);
      const current = bot.settings;
      const incoming = { ...body };
      if (!incoming.appSecret) incoming.appSecret = current.appSecret;
      const saved = await bot.update(incoming);
      const template = await loadTemplate();
      const next = bot.status();
      json(res, 200, { ok: true, settings: redacted(saved), status: { ...next, label: template.statusText(next), deliveryText: template.deliveryText(next.lastDelivery), eventsHtml: template.eventsTable(next) } });
    } catch (error: any) {
      json(res, 400, { ok: false, error: String(error?.message ?? error) });
    }
  });

  ctx.web.api(BASE + "api/test", async (_req: any, res: any) => {
    try {
      const current = bot.settings;
      if (!current.appId || !current.appSecret) json(res, 200, { ok: false, detail: "请先填写 AppID 与 AppSecret 并保存" });
      else json(res, 200, await testConnection(current));
    } catch (error: any) {
      json(res, 200, { ok: false, detail: String(error?.message ?? error) });
    }
  });
}

export { sanitize };
