/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 插件冷启动与常驻内存基准（只在 GitHub Actions 运行，不随插件包发布）。
// 用法：node --expose-gc .github/scripts/bench-startup.mjs <插件目录> [--rounds 21] [--ledgers 100] [--label 名称]
// 每项指标在独立子进程中测量：模块 import 耗时与堆/RSS 增量、apply() 就绪耗时与稳定后堆/RSS 增量、启动期账本读取次数。
import { spawnSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
const repoDir = path.resolve(args[0] || process.cwd());
function opt(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? Number(args[index + 1]) : fallback;
}
const rounds = opt("--rounds", 21);
const ledgers = opt("--ledgers", 100);
const label = (() => { const i = args.indexOf("--label"); return i >= 0 ? args[i + 1] : path.basename(repoDir); })();

// 子进程脚本：先纯测模块 import，再搭模拟宿主环境测 apply()。
const childSource = String.raw`
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const repoDir = process.argv[1];
const ledgerCount = Number(process.argv[2] || 100);
const entryUrl = pathToFileURL(path.join(repoDir, 'index.ts')).href;

global.gc();
const beforeImport = process.memoryUsage();
const tImport0 = performance.now();
await import(entryUrl);
const importMs = performance.now() - tImport0;
global.gc();
const afterImport = process.memoryUsage();

// 构造模拟宿主：预置 N 条已完成的投递账本，磁盘读取每次模拟 1ms 延迟。
const { createHash } = await import('node:crypto');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const files = new Map();
files.set('config.json', { appId: 'APP1', appSecret: 'SECRET', deliveryRetention: 100 });
const items = [];
for (let i = 0; i < ledgerCount; i++) {
  const id = 'D' + i;
  items.push(id);
  const at = new Date(Date.now() - i * 60000).toISOString();
  files.set('delivery-' + sha(id) + '.json', {
    version: 1, deliveryId: id, peer: 'c2c:U1', fingerprint: sha('正文' + i),
    texts: ['正文' + i], intervals: [0],
    parts: [{ index: 1, chars: 4, state: 'sent', msgId: 'm' + i, seq: 1, messageId: 'pm' + i, at }],
    createdAt: at, updatedAt: at,
  });
}
files.set('deliveries.json', { version: 1, items });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let configReads = 0;
let readsAfterReady = 0;
let readyFlag = false;
const sockets = [];
class FakeWebSocket {
  constructor(url) { this.url = url; this.listeners = {}; sockets.push(this); setTimeout(() => this.emit('open', {}), 2); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, event) { for (const fn of this.listeners[type] || []) fn(event); }
  send() {}
  close(code) { setTimeout(() => this.emit('close', { code: code || 1000 }), 0); }
}
globalThis.WebSocket = FakeWebSocket;
const jsonResp = (body) => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) });
globalThis.fetch = async (url) => {
  await sleep(8); // 模拟真实网络 RTT（8ms）
  const u = String(url);
  if (u.endsWith('/app/getAppAccessToken')) return jsonResp({ access_token: 'T', expires_in: '7200' });
  if (u.includes('/gateway/bot')) return jsonResp({ url: 'wss://gateway.example.test/ws', shards: 1 });
  return jsonResp({ id: 'M1' });
};

const disposers = [];
const controller = new AbortController();
const ctx = {
  apiVersion: '1.0.0',
  logger: { info() {}, warn() {}, error() {} },
  signal: controller.signal,
  config: {
    read: async (file) => { configReads += 1; if (readyFlag) readsAfterReady += 1; await sleep(1); return files.get(file ?? 'config.json') ?? {}; },
    save: async (file, value) => { files.set(file, value); },
  },
  channels: { register: () => ({ dispose() {}, receive: async () => ({ status: 'accepted' }) }) },
  web: { page: () => () => {}, api: () => () => {} },
  tools: { register: () => () => {} },
  provide() {},
  effect(fn) { const v = fn(); if (typeof v === 'function') disposers.push(v); return v; },
};

// 模块已缓存，apply 前 GC 后的内存作为 apply 增量的基线。
global.gc();
const beforeApply = process.memoryUsage();
const tApply0 = performance.now();
await (await import(entryUrl)).apply(ctx);
const applyMs = performance.now() - tApply0;
readyFlag = true;
let afterApply = null;
await sleep(300); // 等后台启动任务落地
global.gc();
afterApply = process.memoryUsage();

const timeouts = process.getActiveResourcesInfo ? process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length : -1;
controller.abort();
for (const d of disposers) { try { d(); } catch {} }
console.log(JSON.stringify({
  importMs,
  importHeapKB: (afterImport.heapUsed - beforeImport.heapUsed) / 1024,
  importRssKB: (afterImport.rss - beforeImport.rss) / 1024,
  applyMs,
  applyHeapKB: (afterApply.heapUsed - beforeApply.heapUsed) / 1024,
  applyRssKB: (afterApply.rss - beforeApply.rss) / 1024,
  configReadsAfterApply: readsAfterReady,
  configReadsTotal: configReads,
  activeTimeoutsAfterStop: timeouts,
}));
`;

function median(xs) { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
function summarize(values) {
  const med = median(values);
  return { median: Number(med.toFixed(2)), mean: Number(mean(values).toFixed(2)), min: Number(Math.min(...values).toFixed(2)), max: Number(Math.max(...values).toFixed(2)) };
}

const samples = [];
for (let i = 0; i < rounds; i += 1) {
  const run = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", childSource, repoDir, String(ledgers)], { encoding: "utf8", timeout: 60000 });
  if (run.status !== 0) {
    console.error(run.stderr || run.stdout);
    process.exit(run.status || 1);
  }
  samples.push(JSON.parse(run.stdout.trim().split("\n").pop()));
}
const result = { label, repoDir, rounds, ledgers };
for (const key of Object.keys(samples[0])) result[key] = summarize(samples.map((s) => s[key]));
console.log(JSON.stringify(result));