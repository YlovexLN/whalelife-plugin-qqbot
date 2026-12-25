/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

/** 逐段投递账本：记录一次投递的原文分段与每段真实结果。
 *
 * 只依赖宿主公开的插件配置读写（任意 JSON 文件名），不触碰主干内部模块。
 * 账本损坏或越界时一律降级为「未知」，绝不让读盘失败拖垮发送。
 */

export const LEDGER_VERSION = 1;
/** 超过这个段数的记录直接判定不可信（与分段上限一致）。 */
export const MAX_LEDGER_PARTS = 64;
export const MAX_PART_CHARS = 5000;

export type PartState = "sent" | "failed" | "unknown" | "not_sent";

export type LedgerPart = {
  index: number;
  chars: number;
  state: PartState;
  /** 被动回复用的 msg_id 与 msg_seq，续发时沿用。 */
  msgId: string;
  seq: number;
  /** 平台返回的消息 ID；只有 sent 才允许有值。 */
  messageId?: string;
  /** 平台明确拒绝（可证明未送达）时的标记。 */
  notSent?: true;
  error?: string;
  at: string;
};

export type Ledger = {
  version: 1;
  deliveryId: string;
  peer: string;
  /** 原文分段的指纹，用于拒绝「原文已变化」的续发。 */
  fingerprint: string;
  texts: string[];
  intervals: number[];
  parts: LedgerPart[];
  createdAt: string;
  updatedAt: string;
};

export type LedgerStore = {
  read<T = unknown>(file: string): Promise<T>;
  save<T>(file: string, value: T): Promise<void>;
};

export type LedgerCounts = { total: number; sent: number; notSent: number; unknown: number };

const INDEX_FILE = "deliveries.json";

type CreateHash = (typeof import("node:crypto"))["createHash"];
let cachedCreateHash: CreateHash | undefined;

export function digestOf(value: string): string {
  // 延迟加载 node:crypto：插件启动时若无需读写账本正文就不必初始化哈希模块。
  if (!cachedCreateHash) cachedCreateHash = process.getBuiltinModule("node:crypto").createHash;
  return cachedCreateHash("sha256").update(value).digest("hex");
}

export function fingerprintOf(texts: string[]): string {
  return digestOf(texts.join("\u0000"));
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PART_CHARS;
}

function isInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 60000;
}

/** 严格校验：任何一处不符就判定这份账本不可信（返回 null，不抛错）。 */
export function validLedger(value: unknown): Ledger | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== LEDGER_VERSION) return null;
  if (typeof raw.deliveryId !== "string" || !raw.deliveryId) return null;
  if (typeof raw.peer !== "string" || !raw.peer) return null;
  if (typeof raw.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(raw.fingerprint)) return null;
  if (!Array.isArray(raw.texts) || !raw.texts.length || raw.texts.length > MAX_LEDGER_PARTS) return null;
  if (!raw.texts.every(isText)) return null;
  if (!Array.isArray(raw.intervals) || raw.intervals.length !== raw.texts.length) return null;
  if (!raw.intervals.every(isInterval)) return null;
  if (!Array.isArray(raw.parts) || raw.parts.length > raw.texts.length) return null;
  if (!Number.isFinite(Date.parse(String(raw.createdAt))) || !Number.isFinite(Date.parse(String(raw.updatedAt)))) return null;
  for (const [index, part] of raw.parts.entries()) {
    if (!part || typeof part !== "object" || Array.isArray(part)) return null;
    const item = part as Record<string, unknown>;
    if (item.index !== index + 1) return null;
    if (!["sent", "failed", "unknown", "not_sent"].includes(String(item.state))) return null;
    if (typeof item.msgId !== "string" || typeof item.seq !== "number") return null;
    if (item.state === "sent" && typeof item.messageId !== "string") return null;
  }
  return raw as unknown as Ledger;
}

export function countsOf(ledger: Ledger): LedgerCounts {
  const total = ledger.texts.length;
  let sent = 0, unknown = 0;
  for (let index = 0; index < total; index += 1) {
    const part = ledger.parts[index];
    if (!part) continue;
    if (part.state === "sent" && typeof part.messageId === "string") sent += 1;
    else if (part.state !== "failed" || part.notSent !== true) unknown += 1;
  }
  return { total, sent, notSent: total - sent - unknown, unknown };
}

/** 账本读写；所有写操作串行，避免并发覆盖。 */
export class DeliveryLedgers {
  #store: LedgerStore;
  #retention: () => number;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(store: LedgerStore, retention: () => number) {
    this.#store = store;
    this.#retention = retention;
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.#tail.then(fn);
    this.#tail = task.catch(() => undefined);
    return task;
  }

  #file(deliveryId: string): string {
    return "delivery-" + digestOf(deliveryId) + ".json";
  }

  async #index(): Promise<string[]> {
    try {
      const value = await this.#store.read<Record<string, unknown>>(INDEX_FILE);
      const items = value && Array.isArray(value.items) ? value.items : [];
      return (items as unknown[]).filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 200);
    } catch { return []; }
  }

  async #saveIndex(items: string[]): Promise<void> {
    await this.#store.save(INDEX_FILE, { version: 1, items });
  }

  async load(deliveryId: string): Promise<Ledger | null> {
    if (typeof deliveryId !== "string" || !deliveryId) return null;
    try {
      const value = await this.#store.read(this.#file(deliveryId));
      const ledger = validLedger(value);
      return ledger && ledger.deliveryId === deliveryId ? ledger : null;
    } catch { return null; }
  }

  /** 新建账本：所有分段先记为未发送，随后逐段回写真实结果。 */
  begin(input: { deliveryId: string; peer: string; texts: string[]; intervals: number[] }): Promise<Ledger> {
    return this.#serial(async () => {
      const at = new Date().toISOString();
      const ledger: Ledger = {
        version: 1,
        deliveryId: input.deliveryId,
        peer: input.peer,
        fingerprint: fingerprintOf(input.texts),
        texts: input.texts.slice(),
        intervals: input.intervals.slice(),
        parts: [],
        createdAt: at,
        updatedAt: at,
      };
      await this.#store.save(this.#file(ledger.deliveryId), ledger);
      const index = await this.#index();
      if (!index.includes(ledger.deliveryId)) await this.#saveIndex([...index, ledger.deliveryId]);
      return ledger;
    });
  }

  mark(ledger: Ledger, part: LedgerPart): Promise<void> {
    return this.#serial(async () => {
      const parts = ledger.parts.filter((item) => item.index !== part.index);
      parts.push(part);
      parts.sort((a, b) => a.index - b.index);
      ledger.parts = parts;
      ledger.updatedAt = new Date().toISOString();
      await this.#store.save(this.#file(ledger.deliveryId), ledger);
    });
  }

  /** 清理旧账本：未完成的永远保留。 */
  prune(): Promise<void> {
    return this.#serial(async () => {
      const index = await this.#index();
      // 索引总数未超过保留上限时，必然装得下全部记录（含未完成项），无需逐条读账本文件。
      if (index.length <= Math.max(0, this.#retention())) return;
      const keep: string[] = [];
      const finished: Array<{ id: string; updatedAt: string }> = [];
      for (const id of index) {
        const ledger = await this.load(id);
        if (!ledger) continue;
        const counts = countsOf(ledger);
        if (counts.unknown === 0 && counts.notSent === 0) finished.push({ id, updatedAt: ledger.updatedAt });
        else keep.push(id);
      }
      const budget = Math.max(0, this.#retention() - keep.length);
      finished.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      const retained = finished.slice(Math.max(0, finished.length - budget)).map((item) => item.id);
      const items = [...keep, ...retained];
      if (items.length !== index.length) await this.#saveIndex(items);
    });
  }

  async list(): Promise<Ledger[]> {
    const index = await this.#index();
    const out: Ledger[] = [];
    for (const id of index) {
      const ledger = await this.load(id);
      if (ledger) out.push(ledger);
    }
    return out;
  }
}
