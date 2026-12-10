#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 打印发行说明到 stdout，由工作流重定向成 notes.md。
// 从环境变量读值，避免在 shell 里拼反引号。
const e = process.env;
const b = String.fromCharCode(96);
const lines = [
  "## 安装包",
  "",
  "- 文件：" + b + (e.PKG_NAME || "") + b,
  "- 大小：" + (e.PKG_SIZE || "") + " 字节",
  "- SHA-256：" + b + (e.PKG_SHA || "") + b,
  "- 插件版本：" + b + (e.PLUGIN_VERSION || "") + b,
  "- 打包器：" + b + "iinukami/whalelife@" + (e.WHALELIFE_REF || "") + b,
];
console.log(lines.join("\n"));
