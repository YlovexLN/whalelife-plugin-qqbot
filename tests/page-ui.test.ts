/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerSettingsPage } from "../src/page.ts";
import { DEFAULTS } from "../src/config.ts";

async function renderPage(): Promise<string> {
  const pages: any[] = [];
  const ctx: any = {
    web: {
      page(path: string, handler: any, entry: any) { pages.push({ path, handler, entry }); return () => {}; },
      api() { return () => {}; },
    },
  };
  const settings = { ...DEFAULTS, appId: "APP123", appSecret: "SECRET" };
  const bot = {
    settings,
    status: () => ({ gateway: "online", detail: "", received: 1, replied: 2, failed: 0, intents: 33554432, events: [] }),
    update: async (next: unknown) => ({ ...settings, ...(next as object) }),
  };
  registerSettingsPage(ctx, bot);
  let body = "";
  const res = { writeHead() {}, end(value: string) { body = value; } };
  await pages[0].handler({}, res);
  return body;
}

test("新 UI：包含 viewport、宿主基座 CSS 与 .wl-* 布局组件类", async () => {
  const html = await renderPage();
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/u);
  assert.match(html, /<link rel="stylesheet" href="\/ui\/plugin-base\.css">/u);
  assert.match(html, /<main class="wl-page"/u);
  const classes = [
    "wl-page", "wl-header", "wl-title", "wl-desc", "wl-card", "wl-card-title", "wl-stack", "wl-row", "wl-grid",
    "wl-field", "wl-label", "wl-input", "wl-select", "wl-check", "wl-textarea", "wl-hint", "wl-actions",
    "wl-btn", "wl-btn-primary", "wl-badge", "wl-alert", "wl-table-wrap", "wl-table", "wl-empty",
  ];
  for (const name of classes) {
    assert.ok(new RegExp(`class="[^"]*\\b${name}\\b`, "u").test(html), `缺少 ${name} 类`);
  }
});

test("新 UI：响应式、触屏命中区与无固定宽度/遮挡规则", async () => {
  const html = await renderPage();
  assert.ok(html.includes("min-height:100dvh"));
  assert.ok(html.includes("overflow-wrap:anywhere"));
  assert.ok(html.includes("min-width:0"));
  assert.match(html, /@media \(pointer:coarse\)\{[^}]*min-height:44px/u);
  assert.match(html, /grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,260px\),1fr\)\)/u);
  assert.ok(html.includes("overflow-x:auto"));
  assert.doesNotMatch(html, /(?<![-\w])width\s*:\s*(?:[4-9]\d\d|\d{4,})px/u, "不得写死 ≥400px 的宽度");
  assert.doesNotMatch(html, /position\s*:\s*fixed/u);
  assert.doesNotMatch(html, /(?:html|body)[^}]*overflow\s*:\s*hidden/u);
});

test("新 UI：内联主题同步脚本与旧宿主 :where 回退样式", async () => {
  const html = await renderPage();
  assert.ok(html.includes("localStorage.getItem('wl-theme')"));
  assert.ok(html.includes("whalelife:theme"));
  assert.ok(html.includes("whalelife:theme-change"));
  assert.ok(html.includes("whalelife:theme-request"));
  assert.ok(html.includes("window.addEventListener('message'"));
  assert.ok(html.includes("window.addEventListener('storage'"));
  assert.ok(html.includes("prefers-color-scheme: dark"));
  assert.ok(html.includes(":root.dark,:root[data-theme-mode='dark']"));
  assert.ok(html.includes(":where(body)"));
  assert.ok(html.includes("var(--wl-bg,var(--qq-bg))"));
});

test("新 UI：无障碍语义、安全边界与原有控件/接口路径完整保留", async () => {
  const html = await renderPage();
  assert.match(html, /id="actionResult"[^>]*role="status"/u);
  assert.match(html, /id="saveResult"[^>]*role="status"/u);
  assert.ok(html.includes("setAttribute('role', ok ? 'status' : 'alert')") && html.includes("setAttribute('role', 'alert')"));
  assert.ok(html.includes(":focus-visible"));
  assert.ok(html.includes("textContent"));
  assert.equal(html.includes("innerHTML"), false, "不得使用 innerHTML 注入 HTML");
  assert.doesNotMatch(html, /<script\s+src=/u);
  assert.doesNotMatch(html, /<script[^>]+https?:\/\//u);
  assert.doesNotMatch(html, /window\.parent\.(?:document|localStorage|location)/u);
  assert.equal(html.includes("SECRET"), false, "不得回显 AppSecret");

  const ids = [
    "gw", "detail", "recv", "sent", "fail", "refresh", "test", "updated", "actionResult", "lastDelivery", "pending",
    "form", "appId", "appSecret", "permission", "direct", "group", "groupSession", "allowActiveMessage", "maxChars",
    "interject", "interjectWindowMs", "segmentEnabled", "segmentDirect", "segmentGroup", "segmentMaxChars", "segmentMinChars",
    "segmentParagraphs", "segmentDelimiters", "segmentIntervalMs", "segmentMaxParts", "allowUsers", "allowGroups",
    "save", "saveResult", "events",
  ];
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `缺少控件 id="${id}"`);
  for (const path of ["/plugins/qqbot/api/status", "/plugins/qqbot/api/settings", "/plugins/qqbot/api/test"]) {
    assert.ok(html.includes(path), `缺少接口路径 ${path}`);
  }
  assert.ok(html.includes("value.split('\\n')"));
});

test("新 UI：合并后的唯一内联脚本语法正确，在无 window 的替身环境与有主题环境均可执行", async () => {
  const html = await renderPage();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((m) => m[1]);
  assert.equal(scripts.length, 1, "只应有一个内联 script 块");
  const script = scripts[0];
  assert.doesNotThrow(() => new Function(script));

  // 模拟宿主主题环境：localStorage 为 dark，脚本应给 html 加上 dark 并派发主题事件
  const dispatched: any[] = [];
  const listeners: Record<string, any> = {};
  const root = { classList: { toggle(name: string, force: boolean) { assert.equal(name, "dark"); assert.equal(force, true); } }, dataset: {} as any, style: {} as any };
  const win: any = {
    localStorage: { getItem: () => "dark" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { origin: "http://127.0.0.1:8080" },
    addEventListener(type: string, fn: any) { listeners[type] = fn; },
    dispatchEvent(e: any) { dispatched.push(e); },
    parent: { postMessage(msg: any, origin: string) { assert.equal(msg.type, "whalelife:theme-request"); assert.equal(origin, "http://127.0.0.1:8080"); } },
  };
  // window.parent 保持为上面的模拟父窗口（与 window 不是同一对象），从而触发 theme-request 分支。
  const documentMock: any = { documentElement: root, getElementById: () => ({ className: "", textContent: "", style: {}, hidden: true, setAttribute() {} }) };
  win.document = documentMock;
  new Function("window", "document", "localStorage", "CustomEvent", "fetch", "setInterval", "setTimeout", script)(
    win, documentMock, win.localStorage, function (type: string, init: any) { return { type, detail: init?.detail }; },
    async () => ({ json: async () => ({ ok: false }) }), () => 0, (fn: () => void) => { void fn; return 0; },
  );
  assert.equal(root.dataset.themeMode, "dark");
  assert.equal(root.style.colorScheme, "dark");
  assert.ok(dispatched.some((e) => e.type === "whalelife:theme-change"));
});