#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 独立校验发行包：不依赖主仓代码，按 format 1 重新解一遍。
//   node verify-package.mjs <包路径> [期望版本]
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

const [file, expectedVersion] = process.argv.slice(2);
if (!file) {
  console.error("用法：node verify-package.mjs <包路径> [期望版本]");
  process.exit(2);
}
const raw = gunzipSync(readFileSync(file));
const breakAt = raw.indexOf(10);
if (breakAt < 0) throw new Error("包内没有 JSON 清单行");
const manifest = JSON.parse(raw.subarray(0, breakAt).toString("utf8"));
if (manifest.format !== 1) throw new Error("清单 format 不是 1：" + manifest.format);
if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error("清单没有文件条目");

const problems = [];
let at = breakAt + 1;
for (const entry of manifest.files) {
  if (entry.path.startsWith("data/") || entry.path.includes("/data/"))
    problems.push("包内含插件私有数据：" + entry.path);
  const bytes = raw.subarray(at, at + entry.size);
  at += entry.size;
  if (bytes.length !== entry.size) throw new Error("文件被截断：" + entry.path);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
    problems.push("校验和不符：" + entry.path);
  if (entry.path === "plugin.yaml") {
    const version = /^version:[ \t]*(\S+)/m.exec(bytes.toString("utf8"))?.[1];
    if (expectedVersion && version !== expectedVersion)
      problems.push("plugin.yaml 版本是 " + version + "，期望 " + expectedVersion);
  }
}
if (at !== raw.length) problems.push("清单之后有多余字节：" + (raw.length - at));

if (problems.length) {
  console.error("发行包校验失败：\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log("发行包校验通过：" + manifest.files.length + " 个文件");
