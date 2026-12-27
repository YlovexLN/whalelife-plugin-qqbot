/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { redacted, type Settings } from "./config.ts";

function escapeHtml(value: unknown): string {
  // 配置缺字段时不能让整页渲染抛错：插件页面一旦异常，宿主会卸载整个插件。
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function statusText(status: any): string {
  const map: Record<string, string> = {
    idle: "未启动", connecting: "连接中", online: "已连接", reconnecting: "重连中", stopped: "已停止", error: "错误",
  };
  return map[status.gateway] ?? String(status.gateway);
}

export function deliveryText(report: any): string {
  if (!report) return "还没有发送记录。";
  const labels: Record<string, string> = {
    sent: "全部送达", partial: "部分送达", failed: "未送达", unknown: "结果未知", cancelled: "已取消",
  };
  const time = String(report.at ?? "").replace("T", " ").slice(11, 19);
  return "上次发送 " + time + " · " + report.sent + "/" + report.total + " 段已确认 · " +
    (labels[report.status] ?? String(report.status)) + (report.segmented ? "（分段）" : "");
}

export function pendingText(count: number): string {
  return count > 0 ? "未完成投递 " + count + " 条（存在未发送或结果未知的段，不会自动续发）。" : "";
}

/** 服务端接口保留 eventsHtml 字段以兼容契约；前端渲染改用 DOM textContent 安全构建表格。 */
export function eventsTable(status: any): string {
  if (!status.events.length) return "<p class=\"wl-empty\">还没有收到事件。</p>";
  const rows = status.events.slice().reverse().map((event: any) =>
    "<tr><td>" + escapeHtml(event.at.replace("T", " ").slice(0, 19)) + "</td><td>" + escapeHtml(event.kind) +
    "</td><td>" + escapeHtml(event.who) + "</td><td>" + escapeHtml(event.text) + "</td></tr>").join("");
  return "<table class=\"wl-table\"><thead><tr><th>时间</th><th>类型</th><th>来源</th><th>内容</th></tr></thead><tbody>" + rows + "</tbody></table>";
}

/**
 * 方案 A1 适配 WhaleLife v0.1.35 插件 UI 规范：
 * - 引入宿主 /ui/plugin-base.css 与 .wl-* 类；
 * - 内联等价 plugin-theme.js 主题同步脚本（与业务脚本同处一个 script 块）；
 * - :where(...) 低优先级回退样式 + 自有 --qq-* 变量，旧宿主基座 404 时仍完整排版与明暗可读。
 */
const THEME_SCRIPT = [
  "if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.documentElement) { (function () {",
  "var root = document.documentElement;",
  "var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;",
  "var currentMode = 'system';",
  "function validMode(value) { return value === 'system' || value === 'light' || value === 'dark'; }",
  "function readMode() { try { var value = window.localStorage.getItem('wl-theme'); if (validMode(value)) return value; } catch (error) {} return 'system'; }",
  "function resolveDark(mode) { if (mode === 'dark') return true; if (mode === 'light') return false; return !!media && media.matches; }",
  "function applyTheme(mode, dark) { if (validMode(mode)) currentMode = mode; var isDark = typeof dark === 'boolean' ? dark : resolveDark(currentMode); root.classList.toggle('dark', isDark); root.dataset.themeMode = currentMode; root.style.colorScheme = isDark ? 'dark' : 'light'; try { window.dispatchEvent(new CustomEvent('whalelife:theme-change', { detail: { mode: currentMode, dark: isDark } })); } catch (error) {} }",
  "applyTheme(readMode());",
  "window.addEventListener('message', function (event) { if (event.origin !== window.location.origin) return; if (window.parent !== window && event.source !== window.parent) return; var data = event.data; if (!data || typeof data !== 'object' || data.type !== 'whalelife:theme' || !validMode(data.mode)) return; applyTheme(data.mode, typeof data.dark === 'boolean' ? data.dark : undefined); });",
  "window.addEventListener('storage', function (event) { if (event.key !== 'wl-theme') return; applyTheme(validMode(event.newValue) ? event.newValue : 'system'); });",
  "if (media) { var onSystemChange = function () { if (currentMode === 'system') applyTheme('system'); }; if (media.addEventListener) media.addEventListener('change', onSystemChange); else if (media.addListener) media.addListener(onSystemChange); }",
  "try { if (window.parent !== window) window.parent.postMessage({ type: 'whalelife:theme-request' }, window.location.origin); } catch (error) {}",
  " })(); }",
].join("\n");

const STYLE = [
  ":root{--qq-bg:#f6f7f9;--qq-fg:#22272e;--qq-card:#ffffff;--qq-muted:#eef1f5;--qq-border:#d8dee8;--qq-input:#cfd6e2;--qq-muted-fg:#5b6472;--qq-primary:#1f6feb;--qq-primary-fg:#ffffff;--qq-danger:#cf222e;--qq-danger-soft:#fff0f0;--qq-success:#1a7f37;--qq-success-soft:#effaf3;--qq-warning:#9a6700}",
  "@media (prefers-color-scheme: dark){:root:not([data-theme-mode='light']){--qq-bg:#14171c;--qq-fg:#e6e9ee;--qq-card:#1c2129;--qq-muted:#252b35;--qq-border:#323a47;--qq-input:#3d4756;--qq-muted-fg:#a3adbc;--qq-primary:#4c9aff;--qq-primary-fg:#0d1117;--qq-danger:#ff7b72;--qq-danger-soft:#3a1d22;--qq-success:#56d364;--qq-success-soft:#16311f;--qq-warning:#e3b341}}",
  ":root.dark,:root[data-theme-mode='dark']{--qq-bg:#14171c;--qq-fg:#e6e9ee;--qq-card:#1c2129;--qq-muted:#252b35;--qq-border:#323a47;--qq-input:#3d4756;--qq-muted-fg:#a3adbc;--qq-primary:#4c9aff;--qq-primary-fg:#0d1117;--qq-danger:#ff7b72;--qq-danger-soft:#3a1d22;--qq-success:#56d364;--qq-success-soft:#16311f;--qq-warning:#e3b341}",
  "*,*::before,*::after{box-sizing:border-box}[hidden]{display:none!important}",
  ":where(body){margin:0;min-height:100dvh;background:var(--wl-bg,var(--qq-bg));color:var(--wl-fg,var(--qq-fg));font:14px/1.6 var(--wl-font-sans,system-ui,-apple-system,'Segoe UI',sans-serif)}",
  ":where(.wl-page){width:100%;max-width:100%;max-width:1080px;margin:0 auto;padding:clamp(10px,2.2vw,24px);display:flex;flex-direction:column;gap:16px;min-width:0}",
  ":where(.wl-page)>*{min-width:0}",
  ":where(.wl-header){display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0}",
  ":where(.wl-title){margin:0;font-size:20px;line-height:1.3;font-weight:600}",
  ":where(.wl-desc){margin:4px 0 0;max-width:70ch;font-size:12px;color:var(--wl-muted-fg,var(--qq-muted-fg))}",
  ":where(.wl-stack){display:flex;flex-direction:column;gap:12px;min-width:0}",
  ":where(.wl-row),:where(.wl-actions){display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}",
  ":where(.wl-actions){justify-content:flex-end}",
  ":where(.wl-grid){display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px;min-width:0}",
  ":where(.wl-grid)>*{min-width:0}",
  ":where(.wl-card){min-width:0;width:100%;max-width:100%;padding:14px 16px;border:1px solid var(--wl-border,var(--qq-border));border-radius:12px;background:var(--wl-card,var(--qq-card));color:var(--wl-card-fg,var(--qq-fg))}",
  ":where(.wl-card-title),:where(fieldset.wl-card legend){margin:0;font-size:14px;font-weight:600;line-height:1.4}",
  ":where(fieldset.wl-card){margin:0}",
  ":where(.wl-field){display:flex;flex-direction:column;gap:6px;min-width:0}",
  ":where(.wl-label){font-size:13px;font-weight:500}",
  ":where(.wl-input),:where(.wl-select),:where(.wl-textarea){width:100%;max-width:100%;min-width:0;min-height:36px;padding:7px 10px;border:1px solid var(--wl-input,var(--qq-input));border-radius:8px;background:var(--wl-card,var(--qq-card));color:var(--wl-fg,var(--qq-fg));font:inherit;line-height:1.5}",
  ":where(.wl-textarea){min-height:88px;resize:vertical}",
  ":where(.wl-input:focus-visible),:where(.wl-select:focus-visible),:where(.wl-textarea:focus-visible),:where(.wl-btn:focus-visible){outline:2px solid var(--wl-primary,var(--qq-primary));outline-offset:2px}",
  ":where(.wl-check){display:inline-flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.5;cursor:pointer;min-width:0}",
  ":where(.wl-check input){flex:0 0 auto;width:16px;height:16px;margin-top:2px;accent-color:var(--wl-primary,var(--qq-primary))}",
  ":where(.wl-hint){margin:2px 0 0;font-size:12px;color:var(--wl-muted-fg,var(--qq-muted-fg));overflow-wrap:anywhere}",
  ":where(.wl-btn){display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 14px;border:1px solid var(--wl-border,var(--qq-border));border-radius:8px;background:var(--wl-card,var(--qq-card));color:var(--wl-fg,var(--qq-fg));font:inherit;font-size:13px;font-weight:500;cursor:pointer}",
  ":where(.wl-btn-primary){border-color:var(--wl-primary,var(--qq-primary));background:var(--wl-primary,var(--qq-primary));color:var(--wl-primary-fg,var(--qq-primary-fg))}",
  ":where(.wl-btn:disabled){opacity:.55;cursor:not-allowed}",
  ":where(.wl-badge){display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--wl-border,var(--qq-border));border-radius:999px;background:var(--wl-muted,var(--qq-muted));color:var(--wl-muted-fg,var(--qq-muted-fg));font-size:11px;line-height:1.5;white-space:nowrap}",
  ":where(.wl-badge-success){color:var(--wl-success,var(--qq-success));background:var(--wl-success-soft,var(--qq-success-soft))}",
  ":where(.wl-badge-danger){color:var(--wl-danger,var(--qq-danger))}",
  ":where(.wl-alert),#actionResult,#saveResult{display:block;padding:10px 12px;border:1px solid var(--wl-border,var(--qq-border));border-radius:8px;background:var(--wl-muted,var(--qq-muted));font-size:12px;line-height:1.6;overflow-wrap:anywhere;color:var(--wl-fg,var(--qq-fg))}",
  ":where(.wl-alert-error),#actionResult.bad,#saveResult.bad{border-color:var(--wl-danger,var(--qq-danger));background:var(--wl-danger-soft,var(--qq-danger-soft));color:var(--wl-danger,var(--qq-danger))}",
  ":where(.wl-alert-success),#actionResult.ok,#saveResult.ok{border-color:var(--wl-success,var(--qq-success));background:var(--wl-success-soft,var(--qq-success-soft));color:var(--wl-success,var(--qq-success))}",
  ":where(.wl-alert-warning){border-color:var(--wl-warning,var(--qq-warning))}",
  ":where(.wl-table-wrap){max-width:100%;overflow-x:auto;border:1px solid var(--wl-border,var(--qq-border));border-radius:8px}",
  ":where(.wl-table){width:100%;border-collapse:collapse;font-size:13px}",
  ":where(.wl-table th),:where(.wl-table td){padding:8px 10px;border-bottom:1px solid var(--wl-border,var(--qq-border));text-align:left;vertical-align:top;overflow-wrap:anywhere}",
  ":where(.wl-table th){background:var(--wl-muted,var(--qq-muted));color:var(--wl-muted-fg,var(--qq-muted-fg));font-weight:600;white-space:nowrap}",
  ":where(.wl-empty){padding:20px 12px;text-align:center;color:var(--wl-muted-fg,var(--qq-muted-fg));font-size:12px}",
  ".qq-stats{flex-wrap:wrap;overflow-wrap:anywhere}.qq-status-badge{font-size:13px}",
  "@media (max-width:640px){:where(.wl-actions){justify-content:stretch}:where(.wl-actions)>:where(.wl-btn){flex:1 1 auto}:where(.wl-table){min-width:480px}}",
  "@media (pointer:coarse){:where(.wl-btn),:where(.wl-input),:where(.wl-select),:where(.wl-check){min-height:44px}:where(.wl-check input){width:20px;height:20px}}",
].join("");

function badgeClass(gateway: string): string {
  return gateway === "online" ? "wl-badge wl-badge-success qq-status-badge" : gateway === "error" ? "wl-badge wl-badge-danger qq-status-badge" : "wl-badge qq-status-badge";
}

export function html(settings: Settings, status: any, options: { readOnly?: boolean } = {}): string {
  const view = redacted(settings);
  const readOnly = options.readOnly === true;
  const dis = readOnly ? " disabled" : "";
  const secretHint = view.hasSecret ? "已保存（留空则保持不变）" : "尚未填写";
  const pendingLabel = pendingText(Number(status.pendingCount ?? 0));
  const input = (id: string, label: string, type: string, extra: string, hint = "") =>
    "<div class=\"wl-field\"><label class=\"wl-label\" for=\"" + id + "\">" + label + "</label><input class=\"wl-input\" id=\"" + id + "\" type=\"" + type + "\"" + extra + dis + ">" + hint + "</div>";
  return [
    "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    "<title>QQ 官方机器人</title><link rel=\"stylesheet\" href=\"/ui/plugin-base.css\">",
    "<style>", STYLE, "</style></head><body><main class=\"wl-page\">",
    "<header class=\"wl-header\"><div><h1 class=\"wl-title\">QQ 官方机器人</h1>",
    "<p class=\"wl-desc\">通过 QQ 开放平台 Bot API v2 接入单聊与群聊。凭证只在服务端使用，不会下发到页面。</p></div>",
    "<span class=\"", badgeClass(String(status.gateway ?? "")), "\" id=\"gw\">", escapeHtml(statusText(status)), "</span></header>",
    ...(readOnly ? ["<p class=\"wl-alert wl-alert-warning\" id=\"sleepNotice\" role=\"status\">休眠兼容模式已开启：当前不连接 QQ 网关、不接收 QQ 消息，仅提供发送工具与只读设置页；保存与测试动作已停用。要回到完整功能，请编辑插件 data/config.json 把 hibernationCompatible 设为 false 后重载插件。</p>"] : []),
    "<section class=\"wl-card wl-stack\"><h2 class=\"wl-card-title\">连接状态</h2>",
    "<div class=\"wl-row qq-stats\"><span class=\"wl-hint\" id=\"detail\">", escapeHtml(status.detail), "</span></div>",
    "<p class=\"wl-hint\">收到 <span id=\"recv\">", String(status.received), "</span> 条 · 已回复 <span id=\"sent\">", String(status.replied),
    "</span> 条 · 失败 <span id=\"fail\">", String(status.failed), "</span> 条 · intents ", String(status.intents), "</p>",
    "<div class=\"wl-actions\"><span class=\"wl-hint\" id=\"updated\"></span><button type=\"button\" class=\"wl-btn\" id=\"refresh\"" + dis + ">刷新状态</button>",
    "<button type=\"button\" class=\"wl-btn\" id=\"test\"" + dis + ">测试连接</button></div>",
    "<p class=\"wl-alert\" id=\"actionResult\" role=\"status\" aria-live=\"polite\" hidden></p>",
    "<p class=\"wl-hint\" id=\"lastDelivery\">", escapeHtml(deliveryText(status.lastDelivery)), "</p>",
    "<p class=\"wl-alert\" id=\"pending\" role=\"status\"", pendingLabel ? "" : " hidden", ">", escapeHtml(pendingLabel), "</p></section>",
    "<form id=\"form\" class=\"wl-stack\">",
    "<section class=\"wl-card wl-stack\"><h2 class=\"wl-card-title\">凭证与权限</h2><div class=\"wl-grid\">",
    input("appId", "AppID", "text", " value=\"" + escapeHtml(view.appId) + "\" placeholder=\"机器人 AppID\""),
    input("appSecret", "AppSecret", "password", " autocomplete=\"new-password\" value=\"\" placeholder=\"" + escapeHtml(secretHint) + "\"", "<p class=\"wl-hint\">AppSecret 变更后需要重新保存并重连。</p>"),
    "<div class=\"wl-field\"><label class=\"wl-label\" for=\"permission\">权限</label><select class=\"wl-select\" id=\"permission\"" + dis + ">",
    "<option value=\"full\"", view.permission === "full" ? " selected" : "", ">完整（可直接使用工具）</option>",
    "<option value=\"ask\"", view.permission === "ask" ? " selected" : "", ">询问</option>",
    "<option value=\"off\"", view.permission === "off" ? " selected" : "", ">关闭（只读）</option></select>",
    "<p class=\"wl-hint\">首次连接默认「询问」。选「完整」且白名单为空时，任何能联系到机器人的人都会触发工具调用，请先填白名单。</p></div>",
    "</div></section>",
    "<section class=\"wl-card wl-stack\"><h2 class=\"wl-card-title\">消息与回复</h2><div class=\"wl-row\">",
    "<label class=\"wl-check\"><input id=\"direct\" type=\"checkbox\"", view.direct ? " checked" : "", dis, "><span>接收单聊消息</span></label>",
    "<label class=\"wl-check\"><input id=\"group\" type=\"checkbox\"", view.group ? " checked" : "", dis, "><span>接收群聊 @ 消息</span></label></div>",
    "<div class=\"wl-grid\"><div class=\"wl-field\"><label class=\"wl-label\" for=\"groupSession\">群聊会话</label><select class=\"wl-select\" id=\"groupSession\"" + dis + ">",
    "<option value=\"member\"", view.groupSession === "member" ? " selected" : "", ">每位群成员独立会话</option>",
    "<option value=\"group\"", view.groupSession === "group" ? " selected" : "", ">整群共用一个会话</option></select></div>",
    input("maxChars", "单条最大字符数（平台硬上限）", "number", " min=\"100\" max=\"5000\" value=\"" + view.maxChars + "\""), "</div>",
    "<label class=\"wl-check\"><input id=\"allowActiveMessage\" type=\"checkbox\"", view.allowActiveMessage ? " checked" : "", dis, "><span>允许主动消息（被动回复窗口结束后继续发送，受平台频控）</span></label>",
    "<fieldset class=\"wl-card wl-stack\"><legend>插话</legend>",
    "<p class=\"wl-hint\">机器人还在生成回复时，同一个人再补一句会并进当前这一轮，最终只收到一条合并后的回复；关掉则排队到下一轮。</p>",
    "<label class=\"wl-check\"><input id=\"interject\" type=\"checkbox\"", view.interject ? " checked" : "", dis, "><span>允许插话</span></label>",
    input("interjectWindowMs", "合并窗口（毫秒，0 表示立即回复）", "number", " min=\"0\" max=\"3000\" value=\"" + view.interjectWindowMs + "\"",
      "<p class=\"wl-hint\">窗口内连续发来的几条会合并成同一轮，窗口越大越容易合并，但每条消息要多等这么久。</p>"), "</fieldset>",
    "<fieldset class=\"wl-card wl-stack\"><legend>分段发送</legend>",
    "<p class=\"wl-hint\">模型只生成一次完整回复，插件按标点或换行拆成多条依次发送；关闭时保持单条行为。</p>",
    "<div class=\"wl-row\"><label class=\"wl-check\"><input id=\"segmentEnabled\" type=\"checkbox\"", view.segmentEnabled ? " checked" : "", dis, "><span>启用分段发送</span></label>",
    "<label class=\"wl-check\"><input id=\"segmentDirect\" type=\"checkbox\"", view.segmentDirect ? " checked" : "", dis, "><span>单聊启用</span></label>",
    "<label class=\"wl-check\"><input id=\"segmentGroup\" type=\"checkbox\"", view.segmentGroup ? " checked" : "", dis, "><span>群聊启用</span></label></div>",
    "<div class=\"wl-grid\">",
    input("segmentMaxChars", "单段最大字符数", "number", " min=\"50\" max=\"5000\" value=\"" + view.segmentMaxChars + "\""),
    input("segmentMinChars", "单段最小字符数（尾段不足时并入上一段）", "number", " min=\"20\" max=\"1000\" value=\"" + view.segmentMinChars + "\""),
    input("segmentIntervalMs", "分段发送间隔（毫秒）", "number", " min=\"0\" max=\"10000\" value=\"" + view.segmentIntervalMs + "\""),
    input("segmentMaxParts", "最多分段数", "number", " min=\"1\" max=\"64\" value=\"" + view.segmentMaxParts + "\""), "</div>",
    "<label class=\"wl-check\"><input id=\"segmentParagraphs\" type=\"checkbox\"", view.segmentParagraphs ? " checked" : "", dis, "><span>空行强制分段（多段回复拆成多条）</span></label>",
    // 注意属性顺序 type="text" maxlength="40" value="..."，与既有测试断言保持一致。
    input("segmentDelimiters", "额外分段标点", "text", " maxlength=\"40\" value=\"" + escapeHtml(view.segmentDelimiters) + "\" placeholder=\"默认按 。！？!?；;… 与换行分段\""),
    "<p class=\"wl-hint\">超过最多分段数时整条回复都不发送，避免刷屏或越过平台限制；若只是空行分段导致超限，会先退回按长度分段。</p></fieldset>",
    "<div class=\"wl-grid\">",
    "<div class=\"wl-field\"><label class=\"wl-label\" for=\"allowUsers\">用户白名单</label><textarea class=\"wl-textarea\" id=\"allowUsers\" placeholder=\"每行一个 openid，留空表示不限制\"" + dis + ">", escapeHtml((view.allowUsers ?? []).join("\n")), "</textarea></div>",
    "<div class=\"wl-field\"><label class=\"wl-label\" for=\"allowGroups\">群白名单</label><textarea class=\"wl-textarea\" id=\"allowGroups\" placeholder=\"每行一个 group_openid，留空表示不限制\"" + dis + ">", escapeHtml((view.allowGroups ?? []).join("\n")), "</textarea></div>",
    "</div>",
    "<section class=\"wl-card wl-stack\"><h2 class=\"wl-card-title\">运行模式</h2>",
    "<label class=\"wl-check\"><input id=\"hibernationCompatible\" type=\"checkbox\"", view.hibernationCompatible ? " checked" : "", dis, "><span>休眠兼容模式（保存后重载插件生效）</span></label>",
    "<p class=\"wl-hint\">开启并重载后不连接 QQ 网关、不接收 QQ 消息、不注册渠道与 qqbot 服务、不注册 POST 接口，只保留发送工具与只读设置页，供宿主在空闲时释放进程；关闭并重载恢复完整功能。</p></section>",
    "<div class=\"wl-actions\"><button class=\"wl-btn wl-btn-primary\" id=\"save\" type=\"submit\"" + dis + ">保存并重连</button></div>",
    "<p id=\"saveResult\" class=\"wl-alert\" role=\"status\" aria-live=\"polite\" hidden></p></section></form>",
    "<section class=\"wl-card wl-stack\"><h2 class=\"wl-card-title\">最近事件</h2><div class=\"wl-table-wrap\" id=\"events\">", eventsTable(status), "</div></section>",
    "<p class=\"wl-hint\">提醒：群/单聊事件属于特殊 intents，需要在 QQ 开放平台申请权限；未开通时网关会以 4014 断开。</p>",
    "</main><script>", THEME_SCRIPT, ...(readOnly ? [] : ["\n", SCRIPT]), "</script></body></html>",
  ].join("");
}

const SCRIPT = [
  "const api = (path, body) => fetch(path, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body||{})}).then(r => r.json());",
  "const $ = (id) => document.getElementById(id);",
  "const lines = (value) => value.split('\\n').map(s => s.trim()).filter(Boolean);",
  "const settled = new Set(['online', 'error', 'idle', 'stopped']);",
  "function tone(el, text, ok) {",
  "  el.className = ok ? 'ok' : 'bad';",
  "  if (typeof el.setAttribute === 'function') el.setAttribute('role', ok ? 'status' : 'alert');",
  "  el.textContent = text;",
  "  if ('hidden' in el || typeof el.hidden === 'boolean') el.hidden = !text;",
  "}",
  "function show(text, ok) { const el = $('actionResult'); el.className = 'hint ' + (ok ? 'ok' : 'bad'); el.textContent = text; if ('hidden' in el || typeof el.hidden === 'boolean') el.hidden = !text; if (typeof el.setAttribute === 'function') el.setAttribute('role', ok ? 'status' : 'alert'); }",
  "const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));",
  "function stamp() { return new Date().toLocaleTimeString(); }",
  "function badgeClassOf(gw) { return gw === 'online' ? 'wl-badge wl-badge-success qq-status-badge' : gw === 'error' ? 'wl-badge wl-badge-danger qq-status-badge' : 'wl-badge qq-status-badge'; }",
  "function renderEvents(status) {",
  "  const box = $('events');",
  "  if (!box || typeof document.createElement !== 'function') return;",
  "  while (box.firstChild && typeof box.removeChild === 'function') box.removeChild(box.firstChild);",
  "  const events = Array.isArray(status.events) ? status.events.slice().reverse() : [];",
  "  if (!events.length) { const p = document.createElement('p'); p.className = 'wl-empty'; p.textContent = '还没有收到事件。'; box.appendChild(p); return; }",
  "  const table = document.createElement('table'); table.className = 'wl-table';",
  "  const head = document.createElement('thead'); const hr = document.createElement('tr');",
  "  for (const title of ['时间', '类型', '来源', '内容']) { const th = document.createElement('th'); th.textContent = title; hr.appendChild(th); }",
  "  head.appendChild(hr); table.appendChild(head);",
  "  const body = document.createElement('tbody');",
  "  for (const event of events) {",
  "    const tr = document.createElement('tr');",
  "    const values = [String(event.at || '').replace('T', ' ').slice(0, 19), String(event.kind || ''), String(event.who || ''), String(event.text || '')];",
  "    for (const value of values) { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); }",
  "    body.appendChild(tr);",
  "  }",
  "  table.appendChild(body); box.appendChild(table);",
  "}",
  "function paint(status) {",
  "  const gw = $('gw'); gw.textContent = status.label; gw.className = badgeClassOf(status.gateway);",
  "  $('detail').textContent = status.detail || '';",
  "  $('recv').textContent = status.received;",
  "  $('sent').textContent = status.replied;",
  "  $('fail').textContent = status.failed;",
  "  renderEvents(status);",
  "  $('lastDelivery').textContent = status.deliveryText;",
  "  const pending = $('pending'); pending.textContent = status.pendingText; if ('hidden' in pending || typeof pending.hidden === 'boolean') pending.hidden = !status.pendingText;",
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
  "    allowGroups: lines($('allowGroups').value),",
  "    hibernationCompatible: $('hibernationCompatible').checked",
  "  };",
  "  busy = true;",
  "  const saveEl = $('saveResult');",
  "  try {",
  "    const r = await api('/plugins/qqbot/api/settings', payload);",
  "    saveEl.className = r.ok ? 'ok' : 'bad';",
  "    if (!r.ok) { saveEl.textContent = r.error || '保存失败'; if (typeof saveEl.setAttribute === 'function') saveEl.setAttribute('role', 'alert'); busy = false; return; }",
  "    if (r.settings && r.settings.hibernationCompatible === true) { saveEl.className = 'ok'; saveEl.textContent = '已保存；休眠兼容模式将在重载插件后生效。'; busy = false; return; }",
  "    $('appSecret').value = '';",
  "    paint(r.status);",
  "    saveEl.textContent = '已保存，正在重连…';",
  "    const status = await waitForGateway(30000);",
  "    if (!status) { saveEl.className = 'bad'; saveEl.textContent = '已保存，但读不到连接状态，请点「刷新状态」。'; if (typeof saveEl.setAttribute === 'function') saveEl.setAttribute('role', 'alert'); }",
  "    else if (status.gateway === 'online') { saveEl.className = 'ok'; saveEl.textContent = '已保存，已连接。'; }",
  "    else if (status.gateway === 'error') { saveEl.className = 'bad'; saveEl.textContent = '已保存，但连接失败：' + (status.detail || status.lastError || '未知原因'); if (typeof saveEl.setAttribute === 'function') saveEl.setAttribute('role', 'alert'); }",
  "    else { saveEl.className = 'ok'; saveEl.textContent = '已保存，但网关没有连上（' + status.label + '），请点「刷新状态」重试。'; }",
  "  } catch (error) {",
  "    saveEl.className = 'bad';",
  "    saveEl.textContent = '保存请求失败：' + String(error && error.message || error);",
  "    if (typeof saveEl.setAttribute === 'function') saveEl.setAttribute('role', 'alert');",
  "  }",
  "  busy = false;",
  "};",
  "// 页面开着时定时刷新，重连、收到新消息、断线都能自己反映出来。",
  "setInterval(() => { if (!busy) void refresh(); }, 5000);",
].join("\n");
