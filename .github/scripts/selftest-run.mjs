#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 投稿前自测：在临时空实例里从零安装、走一遍用户流程，再验证升级。
// 三个平台（linux/x64、linux/arm64、win32/x64）跑同一份逻辑，不依赖 shell 特性。
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const argOf = (name, fallback) => {
  const index = process.argv.indexOf("--" + name);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const mainDir = resolve(argOf("whalelife", "whalelife"));
// 先转绝对路径：后面会 chdir 进临时实例，相对路径就失效了。
const freshCatalog = resolve(argOf("fresh"));
const upgradeCatalog = argOf("upgrade") ? resolve(argOf("upgrade")) : "";
const id = argOf("id", "qqbot");
const version = argOf("version");
const explicitPrevious = argOf("previous", "");
/** 旧版从升级草稿里推导：取不是候选版本的最高版本号，避免在流水线里写死版本。 */
function previousFromCatalog(file, current) {
  try {
    const both = JSON.parse(readFileSync(file, "utf8"));
    const entry = (both.community ?? []).find((item) => item.id === id);
    const candidates = [...new Set((entry?.verifiedReleases ?? []).map((r) => r.version).filter((v) => v && v !== current))];
    if (!candidates.length) return "";
    const rank = (v) => v.split(".").map(Number);
    candidates.sort((a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    return candidates[candidates.length - 1];
  } catch {
    return "";
  }
}
const previous = explicitPrevious || (upgradeCatalog ? previousFromCatalog(upgradeCatalog, version) : "");
const reportPath = resolve(argOf("report", "selftest-report.json"));
const withUpgrade = argOf("upgrade-run", "true") !== "false";
if (!freshCatalog || !version) throw Error("用法：node selftest-run.mjs --fresh <草稿> [--upgrade <草稿>] --version <版本> [--previous <旧版>] [--report <路径>]");

const load = async (path, name) => {
  const module = await import(pathToFileURL(join(mainDir, path)).href);
  if (!module[name]) throw Error("主仓 " + path + " 没有导出 " + name + "（主仓目录：" + mainDir + "）");
  return module[name];
};
const boot = await load("core/index.ts", "boot");
const CommunityPackages = await load("core/community-packages.ts", "CommunityPackages");
const reviewedCommunityEntries = await load("core/community-reviews.ts", "reviewedCommunityEntries");

const checks = [];
const record = (name, status, detail) => { checks.push({ name, status, detail }); console.log("[" + status + "] " + name + (detail ? " — " + detail : "")); };
const assert = (ok, message) => { if (!ok) throw Error(message); };

async function instance(tag) {
  const root = await mkdtemp(join(tmpdir(), "qqbot-selftest-" + tag + "-"));
  const previousCwd = process.cwd();
  process.chdir(root);
  const config = JSON.parse(await readFile(join(mainDir, "config.example.json"), "utf8"));
  config.web = { host: "127.0.0.1", port: 0 };
  config.providers = [];
  config.models = [];
  config.log = { level: "error" };
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/config.json"), JSON.stringify(config), { flag: "wx" });
  const app = await boot(root);
  const base = "http://127.0.0.1:" + app.web.server.address().port;
  return {
    app, root, base,
    async close() {
      try { await app.close(); } finally {
        process.chdir(previousCwd);
        if (argOf("keep", "") !== "true") await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    },
  };
}

const packagesOf = (app, catalogPath) => {
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  return new CommunityPackages(app.runtime, reviewedCommunityEntries(catalog));
};

async function http(base, path, init) {
  const response = await fetch(base + path, init);
  const text = await response.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body, headers: response.headers };
}

async function login(base) {
  const first = await http(base, "/api/login", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "" }),
  });
  assert(first.status === 200, "登录失败：HTTP " + first.status);
  const cookie = (first.headers.getSetCookie?.() ?? []).map((line) => line.split(";")[0]).join("; ");
  assert(cookie, "登录没有拿到 cookie");
  return cookie;
}

// 第一段：从零安装 + 用户流程
{
  const env = await instance("fresh");
  try {
    const packages = packagesOf(env.app, freshCatalog);
    const { plugins } = await packages.list();
    const plan = plugins.find((p) => p.id === id);
    assert(plan, "草稿目录里没有 " + id + " 的安装计划");
    assert(plan.action === "install", "安装计划动作是 " + plan.action + "，原因：" + (plan.reason ?? ""));
    assert(plan.version === version, "计划版本是 " + plan.version + "，期望 " + version);
    record("安装计划", "pass", "平台 " + process.platform + "/" + process.arch + "，版本 " + plan.version);

    await packages.apply({ id, action: "install", planKey: plan.planKey });
    const installed = env.app.runtime.list().find((p) => p.id === id);
    assert(installed?.status === "active", "安装后状态是 " + installed?.status);
    assert(installed?.version === version, "安装后版本是 " + installed?.version);
    record("从零安装并启用", "pass", "版本 " + installed.version + "，状态 " + installed.status);

    const cookie = await login(env.base);
    const authed = { cookie };
    const status = await http(env.base, "/api/status", { headers: authed });
    assert(status.status === 200, "状态接口 HTTP " + status.status);
    const page = (status.body.pluginPages ?? []).find((p) => p.owner === id);
    assert(page?.path === "/plugins/" + id + "/settings", "插件页没有注册");

    const saved = await http(env.base, "/plugins/" + id + "/api/settings", {
      method: "POST", headers: { ...authed, "content-type": "application/json" },
      body: JSON.stringify({ maxChars: 1234, permission: "full" }),
    });
    assert(saved.status === 200 && saved.body?.ok, "设置保存失败：" + JSON.stringify(saved.body).slice(0, 160));
    record("设置保存", "pass", "maxChars 写入 1234");

    await http(env.base, "/api/plugin", {
      method: "POST", headers: { ...authed, "content-type": "application/json" },
      body: JSON.stringify({ id, action: "reload" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const html = await fetch(env.base + "/plugins/" + id + "/settings", { headers: authed }).then((r) => r.text());
    assert(html.includes('id="maxChars"') && html.includes('value="1234"'), "重载后设置没有保留");
    assert(html.includes("QQ 官方机器人"), "设置页没有正常渲染");
    record("设置持久化与页面渲染", "pass", "重载后仍为 1234");

    const stop = await http(env.base, "/api/plugin", {
      method: "POST", headers: { ...authed, "content-type": "application/json" },
      body: JSON.stringify({ id, action: "stop" }),
    });
    assert(stop.status === 200, "停用请求失败：" + stop.status);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const stopped = await http(env.base, "/api/status", { headers: authed });
    const stoppedEntry = (stopped.body.plugins ?? []).find((p) => p.id === id);
    assert(stoppedEntry?.status === "stopped", "停用后状态是 " + stoppedEntry?.status);
    const others = (stopped.body.plugins ?? []).filter((p) => p.id !== id && p.status === "blocked");
    assert(others.length === 0, "停用 " + id + " 后其他插件异常：" + others.map((p) => p.id).join(","));
    record("停用不影响其他插件", "pass", "其他插件无 blocked");

    const start = await http(env.base, "/api/plugin", {
      method: "POST", headers: { ...authed, "content-type": "application/json" },
      body: JSON.stringify({ id, action: "start" }),
    });
    assert(start.status === 200, "启用请求失败：" + start.status);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const resumed = await http(env.base, "/api/status", { headers: authed });
    assert((resumed.body.plugins ?? []).find((p) => p.id === id)?.status === "active", "重新启用后没有回到 active");
    record("停用后再启用", "pass", "回到 active");
  } catch (error) {
    record("从零安装与用户流程", "fail", String(error?.message ?? error));
  } finally {
    await env.close();
  }
}

// 第二段：升级（旧版 → 候选版），配置与投递账本必须保留
if (!withUpgrade) {
  record("升级", "skip", "本次未启用升级检查");
} else if (!upgradeCatalog || !previous) {
  record("升级", "skip", "缺少升级草稿或旧版本号");
} else {
  const env = await instance("upgrade");
  try {
    const both = JSON.parse(await readFile(upgradeCatalog, "utf8"));
    const onlyPrevious = structuredClone(both);
    onlyPrevious.community = onlyPrevious.community.map((item) => item.id === id
      ? { ...item, version: previous, verifiedReleases: item.verifiedReleases.filter((r) => r.version === previous) }
      : item);
    const seedPath = join(env.root, "catalog-previous.json");
    await writeFile(seedPath, JSON.stringify(onlyPrevious));

    const seed = new CommunityPackages(env.app.runtime, reviewedCommunityEntries(onlyPrevious));
    const before = (await seed.list()).plugins.find((p) => p.id === id);
    assert(before?.action === "install" && before.version === previous, "旧版安装计划不可用：" + (before?.reason ?? before?.action));
    await seed.apply({ id, action: "install", planKey: before.planKey });
    assert(env.app.runtime.list().find((p) => p.id === id)?.version === previous, "旧版没有装上");
    record("旧版安装", "pass", "版本 " + previous);

    const dataDir = join(env.root, "plugins", id, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "config.json"), JSON.stringify({ appId: "SELFTEST", maxChars: 1234, interject: true }, null, 2));
    await writeFile(join(dataDir, "delivery-selftest.json"), JSON.stringify({ version: 1, deliveryId: "delivery_selftest" }));

    const next = new CommunityPackages(env.app.runtime, reviewedCommunityEntries(JSON.parse(await readFile(upgradeCatalog, "utf8"))));
    const plan = await next.updatePlan(id, version);
    assert(plan?.action === "update", "更新计划动作是 " + plan?.action + "，原因：" + (plan?.reason ?? ""));
    await next.applyUpdate({ id, version, planKey: plan.planKey });
    const updated = env.app.runtime.list().find((p) => p.id === id);
    assert(updated?.version === version, "升级后版本是 " + updated?.version);
    assert(updated?.status === "active", "升级后状态是 " + updated?.status);

    const config = JSON.parse(await readFile(join(dataDir, "config.json"), "utf8"));
    assert(config.appId === "SELFTEST" && config.maxChars === 1234, "升级后配置没有保留");
    await readFile(join(dataDir, "delivery-selftest.json"), "utf8");
    record("升级到候选版", "pass", previous + " → " + version + "，配置与账本保留");
  } catch (error) {
    record("升级到候选版", "fail", String(error?.message ?? error));
  } finally {
    await env.close();
  }
}

const failed = checks.filter((c) => c.status === "fail");
const report = {
  plugin: id, version, previous: previous || null,
  platform: process.platform, arch: process.arch, node: process.version, hostRef: argOf("host-ref", ""),
  checks, ok: failed.length === 0,
};
await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log("报告已写入 " + reportPath + "（" + (report.ok ? "全部通过" : failed.length + " 项失败") + "）");
if (!report.ok) process.exitCode = 1;
