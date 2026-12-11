#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 投稿前自测用的草稿目录：不写回公开目录，只喂给 selftest-run.mjs。
// 输出两份：fresh（只含候选版本，用于从零安装）与 upgrade（旧版 + 候选，用于升级）。
import { readFileSync, writeFileSync } from "node:fs";

const argOf = (name, fallback) => {
  const index = process.argv.indexOf("--" + name);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const id = argOf("id", "qqbot");
const version = argOf("version");
const source = argOf("source", "");
const assetJson = argOf("asset-json", "");
let assetUrl = argOf("asset", "");
let sizeBytes = Number(argOf("size", "0"));
let sha256 = argOf("sha", "");
if (assetJson) {
  const asset = JSON.parse(readFileSync(assetJson, "utf8"));
  assetUrl = asset.url ?? assetUrl;
  sizeBytes = asset.sizeBytes ?? sizeBytes;
  sha256 = asset.sha256 ?? sha256;
}
const outFresh = argOf("fresh");
const outUpgrade = argOf("upgrade");

if (!version || !outFresh || !outUpgrade) throw Error("用法：node selftest-catalog.mjs --version <版本> --fresh <路径> --upgrade <路径> [--asset-json <核对结果>] [--source <本地目录>]");
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("候选版本必须是稳定版号：" + version);

const catalogUrl = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/catalog.json";
const catalog = source
  ? JSON.parse(readFileSync(source, "utf8"))
  : await (async () => {
    const response = await fetch(catalogUrl, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw Error("读取公开目录失败：HTTP " + response.status);
    return response.json();
  })();

const entry = catalog.community?.find((item) => item.id === id);
if (!entry) throw Error("公开目录里没有 " + id + " 条目");

const perPlatform = entry.verifiedReleases.filter((r) => r.platform !== "any" && r.arch !== "any");
const base = perPlatform[0];
if (!base) throw Error(id + " 没有可复制的逐平台记录");

// 候选版本可能已经在公开目录里（重测已发布版本时），这些记录不能当作升级起点，
// 否则同一版本每个平台会出现两次，校验器判「同版本的平台匹配重复」。
const previousRecords = perPlatform.filter((r) => r.version !== version);
const rank = (v) => v.split(".").map(Number);
const previousVersion = previousRecords.map((r) => r.version).sort((a, b) => {
  const x = rank(a), y = rank(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}).pop() ?? "";
const platforms = [...new Map(perPlatform.map((r) => [r.platform + "/" + r.arch, { platform: r.platform, arch: r.arch }])).values()];
const candidate = platforms.map((p) => ({
  ...base,
  version,
  platform: p.platform,
  arch: p.arch,
  ...(assetUrl ? { assetUrl, sizeBytes, sha256 } : {}),
}));

if (assetUrl && (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256)))
  throw Error("给了附件直链就要同时给出正确的字节数与 SHA-256");

const clone = (records) => {
  const copy = structuredClone(catalog);
  copy.community = copy.community.map((item) => item.id === id ? { ...item, version, verifiedReleases: records } : item);
  return copy;
};

writeFileSync(outFresh, JSON.stringify(clone(candidate), null, 2) + "\n");
writeFileSync(outUpgrade, JSON.stringify(clone([...previousRecords, ...candidate]), null, 2) + "\n");
console.log("草稿目录：" + outFresh + " / " + outUpgrade);
console.log("旧版 " + (previousVersion || "（目录里没有其它版本，跳过升级检查）") + "（" + platforms.length + " 平台）→ 候选 " + version + "（" + platforms.length + " 平台）");
