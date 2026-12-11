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

function escapeHtml(value: unknown): string {
  // 配置缺字段时不能让整页渲染抛错：插件页面一旦异常，宿主会卸载整个插件。
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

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

function statusText(status: any): string {
  const map: Record<string, string> = {
    idle: "未启动", connecting: "连接中", online: "已连接", reconnecting: "重连中", stopped: "已停止", error: "错误",
  };
  return map[status.gateway] ?? String(status.gateway);
}

function deliveryText(report: any): string {
  if (!report) return "还没有发送记录。";
  const labels: Record<string, string> = {
    sent: "全部送达", partial: "部分送达", failed: "未送达", unknown: "结果未知", cancelled: "已取消",
  };
  const time = String(report.at ?? "").replace("T", " ").slice(11, 19);
  return "上次发送 " + time + " · " + report.sent + "/" + report.total + " 段已确认 · " +
    (labels[report.status] ?? String(report.status)) + (report.segmented ? "（分段）" : "");
}

function pendingText(count: number): string {
  return count > 0 ? "未完成投递 " + count + " 条（存在未发送或结果未知的段，不会自动续发）。" : "";
}

function eventsTable(status: any): string {
  if (!status.events.length) return "<p class=\"muted\">还没有收到事件。</p>";
  const rows = status.events.slice().reverse().map((event: any) =>
    "<tr><td>" + escapeHtml(event.at.replace("T", " ").slice(0, 19)) + "</td><td>" + escapeHtml(event.kind) +
    "</td><td>" + escapeHtml(event.who) + "</td><td>" + escapeHtml(event.text) + "</td></tr>").join("");
  return "<table><thead><tr><th>时间</th><th>类型</th><th>来源</th><th>内容</th></tr></thead><tbody>" + rows + "</tbody></table>";
}

const STYLE = [
  ":root{color-scheme:light dark}",
  "body{margin:0;font:14px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;background:Canvas;color:CanvasText}",
  "main{max-width:760px;margin:0 auto;padding:24px 20px 64px}",
  "h1{font-size:20px;margin:0 0 4px}",
  ".muted{color:GrayText}",
  ".card{border:1px solid color-mix(in srgb,CanvasText 15%,transparent);border-radius:12px;padding:14px 16px;margin:16px 0}",
  ".row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
  "label{display:block;margin:12px 0 4px;font-weight:600}",
  "input[type=text],input[type=password],input[type=number],select,textarea{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:Canvas;color:CanvasText;font:inherit}",
  "textarea{min-height:60px;font-family:ui-monospace,monospace}",
  "button{padding:8px 14px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:color-mix(in srgb,CanvasText 8%,Canvas);color:CanvasText;font:inherit;cursor:pointer}",
  "button.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}",
  "button:disabled{opacity:.5;cursor:default}",
  "table{width:100%;border-collapse:collapse;font-size:13px}",
  "th,td{text-align:left;padding:6px 8px;border-bottom:1px solid color-mix(in srgb,CanvasText 12%,transparent);vertical-align:top}",
  ".ok{color:#1a7f37}.bad{color:#cf222e}",
  ".hint{font-size:12px;color:GrayText;margin-top:2px}",
].join("");

function html(settings: Settings, status: any): string {
  const view = redacted(settings);
  const secretHint = view.hasSecret ? "已保存（留空则保持不变）" : "尚未填写";
  return [
    "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">",
    "<title>QQ 官方机器人</title><style>", STYLE, "</style></head><body><main>",
    "<h1>QQ 官方机器人</h1>",
    "<p class=\"muted\">通过 QQ 开放平台 Bot API v2 接入单聊与群聊。凭证只在服务端使用，不会下发到页面。</p>",
    "<section class=\"card\"><div class=\"row\"><strong>状态：</strong><span id=\"gw\">", escapeHtml(statusText(status)), "</span>",
    "<span class=\"muted\" id=\"detail\">", escapeHtml(status.detail), "</span></div>",
    "<p class=\"muted\">收到 <span id=\"recv\">", String(status.received), "</span> 条 · 已回复 <span id=\"sent\">", String(status.replied),
    "</span> 条 · 失败 <span id=\"fail\">", String(status.failed), "</span> 条 · intents ", String(status.intents), "</p>",
    "<div class=\"row\"><button id=\"refresh\">刷新状态</button><button id=\"test\">测试连接</button>",
    "<span class=\"muted\" id=\"updated\"></span></div>",
    "<p class=\"hint\" id=\"actionResult\"></p>",
    "<p class=\"hint\" id=\"lastDelivery\">", escapeHtml(deliveryText(status.lastDelivery)), "</p>",
    "<p class=\"hint\" id=\"pending\">", escapeHtml(pendingText(Number(status.pendingCount ?? 0))), "</p></section>",
    "<form id=\"form\" class=\"card\">",
    "<label for=\"appId\">AppID</label><input id=\"appId\" type=\"text\" value=\"", escapeHtml(view.appId), "\" placeholder=\"机器人 AppID\">",
    "<label for=\"appSecret\">AppSecret</label><input id=\"appSecret\" type=\"password\" value=\"\" placeholder=\"", escapeHtml(secretHint), "\">",
    "<p class=\"hint\">AppSecret 变更后需要重新保存并重连。</p>",
    "<label for=\"permission\">权限</label><select id=\"permission\">",
    "<option value=\"full\"", view.permission === "full" ? " selected" : "", ">完整（可直接使用工具）</option>",
    "<option value=\"ask\"", view.permission === "ask" ? " selected" : "", ">询问</option>",
    "<option value=\"off\"", view.permission === "off" ? " selected" : "", ">关闭（只读）</option></select>",
    "<p class=\"hint\">首次连接默认「询问」，陌生人的消息不会直接调用工具。选「完整」且白名单为空时，任何能联系到机器人的人都能触发工具调用，请先填用户或群白名单。</p>",
    "<label><input id=\"direct\" type=\"checkbox\"", view.direct ? " checked" : "", "> 接收单聊消息</label>",
    "<label><input id=\"group\" type=\"checkbox\"", view.group ? " checked" : "", "> 接收群聊 @ 消息</label>",
    "<label for=\"groupSession\">群聊会话</label><select id=\"groupSession\">",
    "<option value=\"member\"", view.groupSession === "member" ? " selected" : "", ">每位群成员独立会话</option>",
    "<option value=\"group\"", view.groupSession === "group" ? " selected" : "", ">整群共用一个会话</option></select>",
    "<label><input id=\"allowActiveMessage\" type=\"checkbox\"", view.allowActiveMessage ? " checked" : "", "> 允许主动消息（被动回复窗口结束后继续发送，受平台频控）</label>",
    "<label for=\"maxChars\">单条最大字符数（平台硬上限）</label><input id=\"maxChars\" type=\"number\" min=\"100\" max=\"5000\" value=\"", String(view.maxChars), "\">",
    "<fieldset class=\"card\"><legend>插话</legend>",
    "<p class=\"hint\">机器人还在生成回复时，同一个人再补一句会并进当前这一轮：模型能看到补充，必要时丢掉已经写好的答复重答，你只会收到一条合并后的回复。关掉则排队到下一轮。</p>",
    "<label><input id=\"interject\" type=\"checkbox\"", view.interject ? " checked" : "", "> 允许插话</label>",
    "<label for=\"interjectWindowMs\">合并窗口（毫秒，0 表示立即回复）</label><input id=\"interjectWindowMs\" type=\"number\" min=\"0\" max=\"3000\" value=\"", String(view.interjectWindowMs), "\">",
    "<p class=\"hint\">窗口内连续发来的几条会合并成同一轮，所以「刚发完又补一句」不会变成两次回复。窗口越大越容易合并，但每条消息要多等这么久。</p>",
    "</fieldset>",
    "<fieldset class=\"card\"><legend>分段发送</legend>",
    "<p class=\"hint\">模型仍然只生成一次完整回复；插件按句末标点或换行拆成多条，按顺序发送。勾选「空行强制分段」时，回复里的空行一定会拆成多条。关闭时保持单条行为。</p>",
    "<label><input id=\"segmentEnabled\" type=\"checkbox\"", view.segmentEnabled ? " checked" : "", "> 启用分段发送</label>",
    "<label><input id=\"segmentDirect\" type=\"checkbox\"", view.segmentDirect ? " checked" : "", "> 单聊启用</label>",
    "<label><input id=\"segmentGroup\" type=\"checkbox\"", view.segmentGroup ? " checked" : "", "> 群聊启用</label>",
    "<label for=\"segmentMaxChars\">单段最大字符数</label><input id=\"segmentMaxChars\" type=\"number\" min=\"50\" max=\"5000\" value=\"", String(view.segmentMaxChars), "\">",
    "<label for=\"segmentMinChars\">单段最小字符数（尾段不足时并入上一段）</label><input id=\"segmentMinChars\" type=\"number\" min=\"20\" max=\"1000\" value=\"", String(view.segmentMinChars), "\">",
    "<label><input id=\"segmentParagraphs\" type=\"checkbox\"", view.segmentParagraphs ? " checked" : "", "> 空行强制分段（多段回复拆成多条）</label>",
    "<label for=\"segmentDelimiters\">额外分段标点</label><input id=\"segmentDelimiters\" type=\"text\" maxlength=\"40\" value=\"", escapeHtml(view.segmentDelimiters), "\" placeholder=\"默认按 。！？!?；;… 与换行分段\">",
    "<label for=\"segmentIntervalMs\">分段发送间隔（毫秒）</label><input id=\"segmentIntervalMs\" type=\"number\" min=\"0\" max=\"10000\" value=\"", String(view.segmentIntervalMs), "\">",
    "<label for=\"segmentMaxParts\">最多分段数</label><input id=\"segmentMaxParts\" type=\"number\" min=\"1\" max=\"64\" value=\"", String(view.segmentMaxParts), "\">",
    "<p class=\"hint\">超过最多分段数时整条回复都不发送，避免刷屏或越过平台限制；若只是空行分段导致超限，会先退回按长度分段。</p>",
    "</fieldset>",
    "<label for=\"allowUsers\">用户白名单</label><textarea id=\"allowUsers\" placeholder=\"每行一个 openid，留空表示不限制\">", escapeHtml((view.allowUsers ?? []).join("\n")), "</textarea>",
    "<label for=\"allowGroups\">群白名单</label><textarea id=\"allowGroups\" placeholder=\"每行一个 group_openid，留空表示不限制\">", escapeHtml((view.allowGroups ?? []).join("\n")), "</textarea>",
    "<div class=\"row\" style=\"margin-top:16px\"><button class=\"primary\" id=\"save\" type=\"submit\">保存并重连</button></div>",
    "<p id=\"saveResult\" class=\"hint\"></p></form>",
    "<section class=\"card\"><h2 style=\"font-size:15px;margin:0 0 8px\">最近事件</h2><div id=\"events\">", eventsTable(status), "</div></section>",
    "<p class=\"hint\">提醒：群/单聊事件属于特殊 intents，需要在 QQ 开放平台申请权限；未开通时网关会以 4014 断开。</p>",
    "</main><script>", SCRIPT, "</script></body></html>",
  ].join("");
}

const SCRIPT = [
  "const api = (path, body) => fetch(path, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body||{})}).then(r => r.json());",
  "const $ = (id) => document.getElementById(id);",
  "const lines = (value) => value.split('\\n').map(s => s.trim()).filter(Boolean);",
  "const settled = new Set(['online', 'error', 'idle', 'stopped']);",
  "// 两个按钮共用同一行提示位：点哪个就替换成哪个的结果，位置始终固定。",
  "function show(text, ok) {",
  "  const el = $('actionResult');",
  "  el.className = 'hint ' + (ok ? 'ok' : 'bad');",
  "  el.textContent = text;",
  "}",
  "const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));",
  "function stamp() { return new Date().toLocaleTimeString(); }",
  "function paint(status) {",
  "  $('gw').textContent = status.label;",
  "  $('detail').textContent = status.detail || '';",
  "  $('recv').textContent = status.received;",
  "  $('sent').textContent = status.replied;",
  "  $('fail').textContent = status.failed;",
  "  $('events').innerHTML = status.eventsHtml;",
  "  $('lastDelivery').textContent = status.deliveryText;",
  "  $('pending').textContent = status.pendingText;",
  "  $('updated').textContent = '更新于 ' + stamp();",
  "}",
  "async function refresh() {",
  "  const r = await api('/plugins/qqbot/api/status');",
  "  if (r.ok) { paint(r.status); return r.status; }",
  "  return null;",
  "}",
  "// 保存后网关会重连，状态是异步变化的；不轮询就会停在保存瞬间的快照上。",
  "async function waitForGateway(limitMs) {",
  "  const until = Date.now() + limitMs;",
  "  let latest = null;",
  "  while (Date.now() < until) {",
  "    const status = await refresh();",
  "    if (status) { latest = status; if (settled.has(status.gateway)) return status; }",
  "    await sleep(700);",
  "  }",
  "  return latest;",
  "}",
  "let busy = false;",
  "$('refresh').onclick = async () => {",
  "  const status = await refresh();",
  "  if (status) show('状态已刷新：' + status.label + ' · 收到 ' + status.received + ' 条 · 已回复 ' + status.replied + ' 条', true);",
  "  else show('刷新失败，请稍后重试', false);",
  "};",
  "$('test').onclick = async () => {",
  "  const button = $('test'); button.disabled = true; show('正在连接…', true);",
  "  try { const r = await api('/plugins/qqbot/api/test'); show(r.detail, r.ok); }",
  "  finally { button.disabled = false; }",
  "};",
  "$('form').onsubmit = async (event) => {",
  "  event.preventDefault();",
  "  const payload = {",
  "    appId: $('appId').value.trim(),",
  "    appSecret: $('appSecret').value,",
  "    permission: $('permission').value,",
  "    direct: $('direct').checked,",
  "    group: $('group').checked,",
  "    groupSession: $('groupSession').value,",
  "    allowActiveMessage: $('allowActiveMessage').checked,",
  "    interject: $('interject').checked,",
  "    interjectWindowMs: Number($('interjectWindowMs').value),",
  "    maxChars: Number($('maxChars').value),",
  "    segmentEnabled: $('segmentEnabled').checked,",
  "    segmentDirect: $('segmentDirect').checked,",
  "    segmentGroup: $('segmentGroup').checked,",
  "    segmentMaxChars: Number($('segmentMaxChars').value),",
  "    segmentMinChars: Number($('segmentMinChars').value),",
  "    segmentParagraphs: $('segmentParagraphs').checked,",
  "    segmentDelimiters: $('segmentDelimiters').value,",
  "    segmentIntervalMs: Number($('segmentIntervalMs').value),",
  "    segmentMaxParts: Number($('segmentMaxParts').value),",
  "    allowUsers: lines($('allowUsers').value),",
  "    allowGroups: lines($('allowGroups').value)",
  "  };",
  "  busy = true;",
  "  const r = await api('/plugins/qqbot/api/settings', payload);",
  "  $('saveResult').className = r.ok ? 'ok' : 'bad';",
  "  if (!r.ok) { $('saveResult').textContent = r.error || '保存失败'; busy = false; return; }",
  "  $('appSecret').value = '';",
  "  paint(r.status);",
  "  $('saveResult').textContent = '已保存，正在重连…';",
  "  const status = await waitForGateway(30000);",
  "  if (!status) { $('saveResult').textContent = '已保存，但读不到连接状态，请点「刷新状态」。'; }",
  "  else if (status.gateway === 'online') { $('saveResult').className = 'ok'; $('saveResult').textContent = '已保存，已连接。'; }",
  "  else if (status.gateway === 'error') { $('saveResult').className = 'bad'; $('saveResult').textContent = '已保存，但连接失败：' + (status.detail || status.lastError || '未知原因'); }",
  "  else { $('saveResult').className = 'bad'; $('saveResult').textContent = '已保存，但网关没有连上（' + status.label + '），请点「刷新状态」重试。'; }",
  "  busy = false;",
  "};",
  "// 页面开着时定时刷新，重连、收到新消息、断线都能自己反映出来。",
  "setInterval(() => { if (!busy) void refresh(); }, 5000);",
].join("\n");

export function registerSettingsPage(ctx: PluginContext, bot: {
  settings: Settings;
  status(): any;
  update(next: unknown): Promise<Settings>;
  pendingDeliveries?(): Promise<unknown[]>;
}): void {
  const pendingCount = async (): Promise<number> => {
    try { return (await bot.pendingDeliveries?.() ?? []).length; }
    catch { return 0; }
  };

  ctx.web.page(BASE + "settings", async (_req: any, res: any) => {
    const status = { ...bot.status(), pendingCount: await pendingCount() };
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html(bot.settings, status));
  }, { title: "QQ 官方机器人", settings: true, navigation: true });

  ctx.web.api(BASE + "api/status", async (_req: any, res: any) => {
    const status = bot.status();
    json(res, 200, { ok: true, status: {
      ...status, label: statusText(status), deliveryText: deliveryText(status.lastDelivery),
      pendingText: pendingText(await pendingCount()), eventsHtml: eventsTable(status),
    } });
  });

  ctx.web.api(BASE + "api/settings", async (req: any, res: any) => {
    try {
      const body = await readBody(req);
      const current = bot.settings;
      const incoming = { ...body };
      if (!incoming.appSecret) incoming.appSecret = current.appSecret;
      const saved = await bot.update(incoming);
      const next = bot.status();
      json(res, 200, { ok: true, settings: redacted(saved), status: { ...next, label: statusText(next), deliveryText: deliveryText(next.lastDelivery), eventsHtml: eventsTable(next) } });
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