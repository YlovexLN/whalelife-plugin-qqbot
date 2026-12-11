#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 三平台通用的试装验证：按草稿目录里本平台的记录下载正式附件、核对字节数与 SHA-256，
// 再装进临时宿主，检查插件状态、设置页渲染，最后关闭并清理。
// 全部用 Node 内置能力实现，不依赖 mkfifo、stat -c 这类 shell 特性，
// 所以 linux/x64、linux/arm64、win32/x64 跑的是同一份代码。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const argOf = (name, fallback) => {
  const index = process.argv.indexOf("--" + name);
  return index > 0 ? process.argv[index + 1] : fallback;
};

const mainDir = resolve(argOf("whalelife", "whalelife"));
const catalogPath = resolve(argOf("catalog", ""));
const id = argOf("id", "qqbot");
const version = argOf("version", "");
const settingsTitle = argOf("title", "QQ 官方机器人");
if (!catalogPath || !version) {
  throw Error("用法：node trial-check.mjs --catalog <catalog.json> --version <版本> [--whalelife <主仓目录>] [--id qqbot]");
}

const checks = [];
const record = (name, status, detail) => {
  checks.push({ name, status, detail });
  console.log("[" + status + "] " + name + (detail ? " — " + detail : ""));
};
const assert = (ok, message) => { if (!ok) throw Error(message); };

/** 目录里本平台的已验证记录。 */
async function platformRecord() {
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const entry = catalog.community?.find((item) => item.id === id);
  assert(entry, "目录里没有 " + id + " 条目");
  const release = (entry.verifiedReleases ?? []).find((item) => item.platform === process.platform && item.arch === process.arch);
  assert(release, "目录里没有 " + process.platform + "/" + process.arch + " 的已验证记录");
  assert(release.version === version, "记录版本是 " + release.version + "，期望 " + version);
  return release;
}

/** 下载附件并核对字节数与 SHA-256。 */
async function verifyAsset(release, dir) {
  const response = await fetch(release.assetUrl, { signal: AbortSignal.timeout(600_000) });
  assert(response.ok, "下载附件失败：HTTP " + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(join(dir, "package.wlpkg.gz"), bytes);
  record("下载正式附件", "pass", bytes.length + " 字节");
  assert(bytes.length === release.sizeBytes, "字节数 " + bytes.length + " 与审核记录 " + release.sizeBytes + " 不一致");
  assert(sha256 === release.sha256, "SHA-256 与审核记录不一致");
  record("核对字节数与 SHA-256", "pass", sha256.slice(0, 16) + "…");
}

/** 起临时实例试装；它打印访问地址后等一行回车才收尾。 */
function startTrial() {
  const child = spawn(process.execPath, [
    join(mainDir, "tools", "trial-community-package.mjs"), catalogPath, id, version, "--install", "--serve",
  ], { cwd: mainDir, stdio: ["pipe", "pipe", "pipe"] });
  const state = { out: "", err: "" };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { state.out += chunk; process.stdout.write(chunk); });
  child.stderr.on("data", (chunk) => { state.err += chunk; process.stderr.write(chunk); });
  return { child, state };
}

async function waitFor(trial, pattern, timeoutMs) {
  const started = Date.now();
  for (;;) {
    const matched = pattern.exec(trial.state.out);
    if (matched) return matched;
    if (trial.child.exitCode !== null) {
      throw Error("试装进程提前退出（" + trial.child.exitCode + "）：" + trial.state.err.slice(-400));
    }
    if (Date.now() - started > timeoutMs) throw Error("等待 " + pattern + " 超时");
    await new Promise((done) => setTimeout(done, 200));
  }
}

async function login(base) {
  const response = await fetch(base + "api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "" }),
    signal: AbortSignal.timeout(20_000),
  });
  assert(response.status === 200, "登录失败：HTTP " + response.status);
  const cookie = (response.headers.getSetCookie?.() ?? []).map((line) => line.split(";")[0]).join("; ");
  assert(cookie, "登录没有拿到 cookie");
  return cookie;
}

const work = await mkdtemp(join(tmpdir(), "qqbot-trial-"));
let trial = null;
try {
  const release = await platformRecord();
  record("目录记录", "pass", process.platform + "/" + process.arch + " → " + release.assetUrl);
  await verifyAsset(release, work);

  trial = startTrial();
  const matched = await waitFor(trial, /http:\/\/127\.0\.0\.1:(\d+)\//, 600_000);
  const base = matched[0];
  record("临时实例就绪", "pass", base);

  const cookie = await login(base);
  const status = await fetch(base + "api/status", { headers: { cookie }, signal: AbortSignal.timeout(20_000) }).then((response) => response.json());
  const plugin = (status.plugins ?? []).find((item) => item.id === id);
  const page = (status.pluginPages ?? []).find((item) => item.owner === id);
  assert(plugin, "宿主里没有 " + id + " 记录");
  assert(plugin.status === "active" && plugin.enabled === true, "插件状态是 " + plugin.status + "，enabled=" + plugin.enabled);
  assert(plugin.version === version, "安装版本是 " + plugin.version + "，期望 " + version);
  record("安装并启用", "pass", "版本 " + plugin.version + "，状态 " + plugin.status);
  assert(page?.path === "/plugins/" + id + "/settings" && page?.settings === true, "设置页没有注册：" + JSON.stringify(page ?? null));

  const html = await fetch(base + "plugins/" + id + "/settings", { headers: { cookie }, signal: AbortSignal.timeout(20_000) }).then((response) => response.text());
  assert(html.includes("<title>" + settingsTitle + "</title>"), "设置页没有按预期打开");
  record("设置页渲染", "pass", "标题「" + settingsTitle + "」");

  trial.child.stdin.write("\n");
  const code = await new Promise((done) => trial.child.on("exit", (value) => done(value)));
  assert(code === 0, "试装工具退出码 " + code);
  record("关闭并清理临时实例", "pass", "退出码 0");
} catch (error) {
  record("试装验证", "fail", String(error?.message ?? error));
  process.exitCode = 1;
} finally {
  if (trial && trial.child.exitCode === null) trial.child.kill();
  await rm(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

const failed = checks.filter((item) => item.status === "fail");
console.log("试装验证完成：" + (failed.length ? failed.length + " 项失败" : "全部通过"));
if (failed.length) process.exitCode = 1;
