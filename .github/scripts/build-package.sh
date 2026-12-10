#!/usr/bin/env bash
# Copyright (c) 2026 iinukami and contributors.
# SPDX-License-Identifier: AGPL-3.0-only
# Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
#
# 用 WhaleLife 主仓的打包器生成插件发行包。
#   ./build-package.sh <插件目录> <输出目录> [主仓引用，默认 v0.1.15]
#
# 主仓是打包器的唯一来源，这里按固定引用拉取，不在插件仓复制一份。
# 输出目录必须在插件目录之外（打包器自己也会检查）。
set -euo pipefail

plugin_dir="${1:?用法：build-package.sh <插件目录> <输出目录> [主仓引用]}"
out_dir="${2:?用法：build-package.sh <插件目录> <输出目录> [主仓引用]}"
ref="${3:-v0.1.15}"

plugin_dir="$(cd "$plugin_dir" && pwd)"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
echo "打包目录：$plugin_dir → $out_dir（主仓 $ref）"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "拉取主仓 iinukami/whalelife@$ref"
git clone --quiet --depth 1 --branch "$ref" https://github.com/iinukami/whalelife "$work/whalelife"
echo "安装打包器依赖"
(cd "$work/whalelife" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)

node "$work/whalelife/tools/build-community-package.mjs" "$plugin_dir" "$out_dir" | tee "$out_dir/manifest.json"

node -e '
const fs = require("node:fs");
const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT,
    "filename=" + m.filename + "\n" +
    "size=" + m.sizeBytes + "\n" +
    "sha256=" + m.sha256 + "\n");
}
console.log(m.filename, m.sizeBytes + " 字节", m.sha256);
' "$out_dir/manifest.json"
