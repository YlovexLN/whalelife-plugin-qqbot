#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 打印发行说明到 stdout，由工作流重定向成 notes.md。
// 从环境变量读值，避免在 shell 里拼反引号；更新日志从仓库根的 CHANGELOG.md 取。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const e = process.env;
const b = String.fromCharCode(96);
const version = e.PLUGIN_VERSION || "";

/** 抽出 CHANGELOG.md 里 `## <版本>` 到下一个 `## ` 之间的内容。 */
function changelogOf(target) {
  if (!target) return "";
  try {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const text = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const heading = new RegExp("^##[ \\t]+" + escaped + "[ \\t]*$", "m").exec(text);
    if (!heading) return "";
    const rest = text.slice(heading.index + heading[0].length);
    const end = rest.search(/^## /m);
    return (end === -1 ? rest : rest.slice(0, end)).trim();
  } catch {
    // 没有 CHANGELOG.md 也不能阻断发版。
    return "";
  }
}

const changelog = changelogOf(version) || "本版更新日志待补。";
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
  changelog,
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
