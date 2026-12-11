#!/usr/bin/env node
/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 自测第 1 条：核对「用户会下载的那份包」——字节数、SHA-256，并与 GitHub 附件元数据交叉验证。
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const argOf = (name, fallback) => {
  const index = process.argv.indexOf("--" + name);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const url = argOf("url");
const version = argOf("version");
const out = argOf("out", "asset.json");
if (!url) throw Error("用法：node selftest-asset.mjs --url <附件直链> [--version <版本>] [--out <路径>]");

const name = decodeURIComponent(url.split("/").pop());
const target = "asset-download-" + name;
const response = await fetch(url, { redirect: "follow", headers: { Accept: "application/octet-stream" } });
if (!response.ok || !response.body) throw Error("下载附件失败：HTTP " + response.status);
await pipeline(Readable.fromWeb(response.body), createWriteStream(target));

const bytes = await readFile(target);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const sizeBytes = bytes.byteLength;
console.log("附件：" + name);
console.log("字节数：" + sizeBytes);
console.log("SHA-256：" + sha256);

// 与 GitHub 发布页的附件元数据交叉验证
let remote = null;
const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/(.+)$/.exec(url);
if (match) {
  const [, owner, repo, tag] = match;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  const api = "https://api.github.com/repos/" + owner + "/" + repo + "/releases/tags/" + encodeURIComponent(tag);
  const info = await fetch(api, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "whalelife-selftest", ...(token ? { Authorization: "Bearer " + token } : {}) },
  });
  if (info.ok) {
    const release = await info.json();
    const asset = (release.assets ?? []).find((item) => item.name === name);
    if (asset) remote = { name: asset.name, sizeBytes: asset.size, digest: asset.digest ?? null };
  }
}
if (remote && remote.sizeBytes !== sizeBytes) throw Error("附件字节数与发布页不一致：" + sizeBytes + " vs " + remote.sizeBytes);
if (remote?.digest?.startsWith("sha256:") && remote.digest.slice(7) !== sha256) throw Error("附件 SHA-256 与发布页不一致");
console.log("发布页元数据：" + (remote ? JSON.stringify(remote) : "读取不到（不阻断，仅记录）"));

await writeFile(out, JSON.stringify({ name, url, version, sizeBytes, sha256, remote }, null, 2) + "\n");
