/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DeliveryLedgers, countsOf, fingerprintOf, validLedger, MAX_LEDGER_PARTS } from "../src/delivery-ledger.ts";

function store(seed: Record<string, unknown> = {}) {
  const files = new Map<string, unknown>(Object.entries(seed));
  return {
    files,
    read: async <T,>(name: string) => (files.has(name) ? files.get(name) as T : ({} as T)),
    save: async <T,>(name: string, value: T) => { files.set(name, value); },
  };
}

function harness(retention = 100) {
  const s = store();
  const ledgers = new DeliveryLedgers(s, () => retention);
  return { ledgers, store: s };
}

test("账本写入后能读回，并能统计逐段状态", async () => {
  const h = harness();
  const ledger = await h.ledgers.begin({ deliveryId: "D1", peer: "c2c:U1", texts: ["甲。", "乙。"], intervals: [400, 0] });
  assert.equal(ledger.fingerprint, fingerprintOf(["甲。", "乙。"]));
  await h.ledgers.mark(ledger, { index: 1, chars: 2, state: "sent", msgId: "M", seq: 1, messageId: "P1", at: new Date().toISOString() });
  const loaded = await h.ledgers.load("D1");
  assert.ok(loaded);
  assert.deepEqual(countsOf(loaded!), { total: 2, sent: 1, notSent: 1, unknown: 0 });
});

test("损坏或越界的账本一律降级为不可读", async () => {
  const at = new Date().toISOString();
  const base = { version: 1, deliveryId: "D9", peer: "c2c:U1", fingerprint: fingerprintOf(["甲。"]), texts: ["甲。"], intervals: [0], parts: [], createdAt: at, updatedAt: at };
  assert.ok(validLedger(base));
  assert.equal(validLedger({ ...base, version: 2 }), null);
  assert.equal(validLedger({ ...base, texts: [] }), null);
  assert.equal(validLedger({ ...base, intervals: [] }), null);
  assert.equal(validLedger({ ...base, fingerprint: "short" }), null);
  assert.equal(validLedger({ ...base, texts: Array.from({ length: MAX_LEDGER_PARTS + 1 }, () => "甲") }), null);
  assert.equal(validLedger({ ...base, parts: [{ index: 1, chars: 2, state: "sent", msgId: "", seq: 1, at }] }), null);
  assert.equal(validLedger("not-json"), null);
});

test("读盘异常时返回 null 而不是抛错", async () => {
  const ledgers = new DeliveryLedgers({
    read: async () => { throw new Error("磁盘错误"); },
    save: async () => { throw new Error("磁盘错误"); },
  }, () => 10);
  assert.equal(await ledgers.load("D1"), null);
  assert.deepEqual(await ledgers.list(), []);
});

test("prune 永久保留未完成投递", async () => {
  const h = harness(2);
  const at = new Date().toISOString();
  for (const id of ["A", "B", "C"]) {
    const ledger = await h.ledgers.begin({ deliveryId: id, peer: "c2c:U1", texts: ["甲。"], intervals: [0] });
    await h.ledgers.mark(ledger, { index: 1, chars: 2, state: "sent", msgId: "M", seq: 1, messageId: "P" + id, at });
  }
  const unfinished = await h.ledgers.begin({ deliveryId: "KEEP", peer: "c2c:U1", texts: ["甲。"], intervals: [0] });
  await h.ledgers.mark(unfinished, { index: 1, chars: 2, state: "failed", msgId: "M", seq: 1, notSent: true, at });
  await h.ledgers.prune();
  const ids = (await h.ledgers.list()).map((item) => item.deliveryId);
  assert.ok(ids.includes("KEEP"), "未完成的投递必须保留");
  assert.equal(ids.length, 2, "总上限 2 条 = 1 条未完成 + 1 条最近的已完成");
});

test("同一分段重复写入只保留最后一次结果", async () => {
  const h = harness();
  const ledger = await h.ledgers.begin({ deliveryId: "D2", peer: "c2c:U1", texts: ["甲。", "乙。"], intervals: [0, 0] });
  const at = new Date().toISOString();
  await h.ledgers.mark(ledger, { index: 1, chars: 2, state: "unknown", msgId: "M", seq: 1, at });
  await h.ledgers.mark(ledger, { index: 1, chars: 2, state: "sent", msgId: "M", seq: 1, messageId: "P1", at });
  const loaded = await h.ledgers.load("D2");
  assert.equal(loaded!.parts.length, 1);
  assert.equal(loaded!.parts[0].state, "sent");
});

test("prune 在索引未超保留上限时不读取任何账本正文文件", async () => {
  const files = new Map<string, unknown>();
  const reads: string[] = [];
  const ledgers = new DeliveryLedgers({
    read: async <T,>(name: string) => {
      reads.push(name);
      return (files.get(name) ?? {}) as T;
    },
    save: async <T,>(name: string, value: T) => { files.set(name, value); },
  }, () => 10);
  for (let i = 0; i < 5; i++) {
    const ledger = await ledgers.begin({ deliveryId: 'D' + i, peer: 'c2c:U1', texts: ['正文'], intervals: [0] });
    await ledgers.mark(ledger, { index: 1, chars: 2, state: 'sent', msgId: 'M', seq: 1, messageId: 'P', at: new Date().toISOString() });
  }
  reads.length = 0;
  await ledgers.prune();
  assert.deepEqual(reads, ['deliveries.json'], '未超保留上限只读索引，不逐条加载账本正文');
});
