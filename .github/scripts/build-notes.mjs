#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 打印发行说明到 stdout，由工作流重定向成 notes.md。
//
// 更新日志优先读 CHANGELOG_FILE：流水线里由 orhun/git-cliff-action@v4 按 .github/cliff.toml
// 生成「上一个版本标签..本次标签」的分组结果。本地预览或该文件缺失时，退回按 git log 现算，
// 所以浅克隆、非 git 目录下也不会阻断发版，只在更新日志处说明读不到历史。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const e = process.env;
const b = String.fromCharCode(96);
const version = e.PLUGIN_VERSION || "";

function tryGit(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** 本次发布的引用：推标签时是标签名；预演、或该引用在本仓不存在时退回 HEAD。 */
function currentRef() {
  const wanted = (e.GITHUB_REF_NAME || e.TAG || "").trim();
  if (wanted && tryGit(["rev-parse", "--verify", "--quiet", wanted + "^{commit}"])) return wanted;
  return "HEAD";
}

/** 上一个版本标签：优先用流水线算好的值，本地退回从父提交向前找最近的 v* 标签。 */
function previousTagOf(ref) {
  const passed = (e.PREVIOUS_TAG || "").trim();
  if (passed) return passed;
  return tryGit(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", ref + "^"]);
}

/** git-cliff 产出的更新日志；没有该文件时返回 null，交给下面的兜底逻辑。 */
function changelogFromFile() {
  const file = (e.CHANGELOG_FILE || "").trim();
  if (!file) return null;
  try {
    const text = readFileSync(file, "utf8").trim();
    return text ? text.split(/\r?\n/) : null;
  } catch {
    return null;
  }
}

const GROUPS = [
  ["新增", ["feat"]],
  ["修复", ["fix"]],
  ["优化", ["perf", "refactor"]],
  ["回退", ["revert"]],
  ["文档", ["docs"]],
  ["维护", ["test", "ci", "build", "chore", "style"]],
];
const OTHER = "其它";
const groupOfType = new Map();
for (const [title, types] of GROUPS) for (const type of types) groupOfType.set(type, title);

const CONVENTIONAL = /^([a-zA-Z]+)(?:\([^)]*\))?!?:[ \t]+(.+)$/;
const MAX_WITHOUT_TAG = 40;

/** 读不到历史的原因；空串表示历史可用。 */
function historyProblem() {
  const shallow = tryGit(["rev-parse", "--is-shallow-repository"]);
  if (shallow === "false") return "";
  if (shallow === "true") {
    return "检出是浅克隆，读不到提交历史；把 checkout 的 fetch-depth 设为 0 才能生成更新日志。";
  }
  return "检出里没有 git 历史，更新日志无法自动生成。";
}

function readCommits(range) {
  const out = tryGit(["log", "--no-merges", "--pretty=format:%h%x1f%s", range]);
  if (!out) return [];
  const commits = [];
  for (const line of out.split("\n")) {
    const at = line.indexOf("\x1f");
    if (at < 0) continue;
    const subject = line.slice(at + 1).trim();
    if (subject) commits.push({ hash: line.slice(0, at), subject });
  }
  return commits;
}

/** 兜底：按提交现算更新日志。 */
function changelogFromGit() {
  const problem = historyProblem();
  if (problem) return ["> " + problem];

  const ref = currentRef();
  const prev = previousTagOf(ref);
  const all = readCommits(prev ? prev + ".." + ref : ref);
  const commits = prev ? all : all.slice(0, MAX_WITHOUT_TAG);
  if (!commits.length) return ["本版没有可列出的提交。"];

  const buckets = new Map();
  for (const { hash, subject } of commits) {
    const matched = CONVENTIONAL.exec(subject);
    const title = (matched && groupOfType.get(matched[1].toLowerCase())) || OTHER;
    const text = matched ? matched[2].trim() : subject;
    if (!buckets.has(title)) buckets.set(title, []);
    buckets.get(title).push("- " + text + "（" + b + hash + b + "）");
  }

  const scope = prev ? b + prev + ".." + ref + b : b + ref + b;
  const lines = ["> 由发布流水线按提交生成：" + scope + "，共 " + commits.length + " 条提交。"];
  for (const [title] of GROUPS) {
    const items = buckets.get(title);
    if (items) lines.push("", "### " + title, "", ...items);
  }
  const other = buckets.get(OTHER);
  if (other) lines.push("", "### " + OTHER, "", ...other);
  return lines;
}

/** 与上一个版本的完整差异链接。 */
function compareLines() {
  const repo = (e.GITHUB_REPOSITORY || "").trim();
  const ref = currentRef();
  const prev = previousTagOf(ref);
  if (!repo || !prev || prev === ref) return [];
  return ["", "**完整差异**：https://github.com/" + repo + "/compare/" + prev + "..." + ref];
}

const changelog = changelogFromFile() ?? changelogFromGit();

const lines = [
  "## 安装包",
  "",
  "- 文件：" + b + (e.PKG_NAME || "") + b,
  "- 大小：" + (e.PKG_SIZE || "") + " 字节",
  "- SHA-256：" + b + (e.PKG_SHA || "") + b,
  "- 插件版本：" + b + version + b,
  "- 打包器：" + b + "iinukami/whalelife@" + (e.WHALELIFE_REF || "") + b,
  "",
  "## 更新日志",
  "",
  ...changelog,
  ...compareLines(),
  "",
  "## 兼容性",
  "",
  "- 插件 ID：" + b + (e.PLUGIN_ID || "qqbot") + b,
  "- 适用 WhaleLife：" + b + "apiVersion 1.x" + b + "（本包使用主仓 " + b + (e.WHALELIFE_REF || "") + b + " 打包）",
  "- 系统 / 架构：" + b + "any" + b + " / " + b + "any" + b + "（纯 Node 内置能力，无原生依赖）",
  "- 必需插件：无（只依赖宿主 " + b + "web" + b + "、" + b + "channels" + b + " 服务）",
  "- 已测环境：" + b + "linux/x64" + b + "、" + b + "linux/arm64" + b + "、" + b + "win32/x64" + b + "（GitHub 托管 runner）",
];
console.log(lines.join("\n"));
