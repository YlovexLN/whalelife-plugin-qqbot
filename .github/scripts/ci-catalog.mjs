#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// CI 用草稿目录：读取公开目录里的 qqbot 条目，补 linux/x64 与 linux/arm64 两条已验证记录。
// 只用于在 GitHub 托管 runner 上验证安装计划，不写回公开目录。
import { writeFileSync } from "node:fs";

const target = process.argv[2];
if (!target) throw Error("用法：node ci-catalog.mjs <输出文件>");

const url = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/catalog.json";
const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw Error("读取公开目录失败：HTTP " + response.status);
const catalog = await response.json();
const entry = catalog.community?.find(item => item.id === "qqbot");
if (!entry) throw Error("公开目录里没有 qqbot 条目");

const existing = entry.verifiedReleases.filter(r => r.platform !== "any" && r.arch !== "any");
const base = existing[0];
if (!base) throw Error("qqbot 没有可复制的逐平台记录");
const record = (platform, arch) => ({ ...base, platform, arch });
entry.verifiedReleases = [
  ...existing.filter(r => !(r.platform === "linux" && (r.arch === "x64" || r.arch === "arm64"))),
  record("linux", "x64"),
  record("linux", "arm64"),
];

writeFileSync(target, JSON.stringify(catalog, null, 2) + "\n");
console.log("草稿目录已写入 " + target + "；qqbot 记录：" +
  entry.verifiedReleases.map(r => r.platform + "/" + r.arch).join(", "));
