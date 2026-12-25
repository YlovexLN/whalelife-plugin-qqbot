/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 对比两份基准 JSON（中位数），输出 Markdown 表格；指定 --check 时若任一核心指标中位数回退超过容差则退出码 1。
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const check = args.includes("--check");
const [baseFile, curFile] = files;
const base = JSON.parse(readFileSync(baseFile, "utf8"));
const cur = JSON.parse(readFileSync(curFile, "utf8"));

const rows = [
  ["importMs", "模块加载耗时 (ms)", "ms"],
  ["applyMs", "apply() 返回耗时 (ms)", "ms"],
  ["importHeapKB", "模块加载堆增量 (KiB)", "kb"],
  ["importRssKB", "模块加载 RSS 增量 (KiB)", "kb"],
  ["applyHeapKB", "apply 后稳定堆增量 (KiB)", "kb"],
  ["applyRssKB", "apply 后稳定 RSS 增量 (KiB)", "kb"],
  ["configReadsAfterApply", "apply 后 300ms 内配置读取次数", "int"],
];

console.log(`| 指标 | 基线（${base.label}）中位数 | 当前（${cur.label}）中位数 | 变化 |`);
console.log("|---|---:|---:|---:|");
const regressions = [];
for (const [key, label, kind] of rows) {
  const b = base[key].median;
  const c = cur[key].median;
  const diff = c - b;
  const pct = b !== 0 ? (diff / Math.abs(b)) * 100 : 0;
  const text = kind === "ms" ? `${diff >= 0 ? "+" : ""}${diff.toFixed(2)} ms (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`
    : kind === "kb" ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)} KiB` : `${diff >= 0 ? "+" : ""}${diff}`;
  console.log(`| ${label} | ${b} | ${c} | ${text} |`);
  // 时间允许 5% 波动容差；堆/RSS 增量不允许增加超过 16 KiB（浮点/布局噪声）。
  const tol = kind === "ms" ? Math.max(1.5, b * 0.05) : kind === "kb" ? 16 : 0;
  if (check && diff > tol) regressions.push(`${label}: 基线 ${b} → 当前 ${c}（+${diff.toFixed(2)}）`);
}

if (regressions.length) {
  console.error("基准出现回退：\n- " + regressions.join("\n- "));
  process.exit(1);
}