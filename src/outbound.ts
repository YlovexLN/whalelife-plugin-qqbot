/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { ApiError, fileTypeOf, type Api } from "./api.ts";
import { segmentText } from "./segment.ts";
import type { Settings } from "./config.ts";

/** 被动回复窗口 60 分钟；单聊 4 次、群 5 次（机器人为群主/管理员时为 50 次，这里取保守值）。 */
export const PASSIVE_WINDOW_MS = 60 * 60 * 1000;
export const DIRECT_REPLY_LIMIT = 4;
export const GROUP_REPLY_LIMIT = 5;

export type Peer =
  | { kind: "direct"; user: string }
  | { kind: "group"; group: string; member: string };

/** peer 约定：单聊 c2c:<user_openid>；群聊 group:<group_openid>[:<member_openid>]。 */
export function parsePeer(peer: string): Peer | null {
  if (typeof peer !== "string") return null;
  if (peer.startsWith("c2c:")) {
    const user = peer.slice(4);
    return user ? { kind: "direct", user } : null;
  }
  if (peer.startsWith("group:")) {
    const rest = peer.slice(6);
    const at = rest.indexOf(":");
    if (at < 0) return rest ? { kind: "group", group: rest, member: "" } : null;
    const group = rest.slice(0, at);
    const member = rest.slice(at + 1);
    return group ? { kind: "group", group, member } : null;
  }
  return null;
}

export function directPeer(userOpenId: string) { return "c2c:" + userOpenId; }
export function groupPeer(groupOpenId: string, memberOpenId?: string) {
  return memberOpenId ? "group:" + groupOpenId + ":" + memberOpenId : "group:" + groupOpenId;
}

/** 按字符数切分，优先在换行处断开，避免把一句话劈成两半。
 * 这是平台硬上限的兜底路径；自然分段见 segment.ts。 */
export function splitText(text: string, maxChars: number): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < Math.floor(limit * 0.6)) cut = limit;
    chunks.push(rest.slice(0, cut).replace(/\s+$/, ""));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.length) chunks.push(rest);
  return chunks;
}

export type SegmentReceipt = {
  /** 从 1 开始的分段序号。 */
  index: number;
  total: number;
  chars: number;
  status: "sent" | "failed" | "unknown" | "skipped";
  msgId: string;
  seq: number;
  error?: string;
  at: string;
};

export type DeliveryStatus = "sent" | "partial" | "failed" | "unknown" | "cancelled";

export type DeliveryReport = {
  peer: string;
  at: string;
  total: number;
  sent: number;
  status: DeliveryStatus;
  segmented: boolean;
  receipts: SegmentReceipt[];
};

/** 分段发送失败：带上已确认送达的段数与逐段回执，方便调用方判断是否需要人工处理。 */
export class SegmentDeliveryError extends Error {
  readonly status: DeliveryStatus;
  readonly sent: number;
  readonly total: number;
  readonly receipts: SegmentReceipt[];
  constructor(message: string, report: DeliveryReport) {
    super(message);
    this.name = "SegmentDeliveryError";
    this.status = report.status;
    this.sent = report.sent;
    this.total = report.total;
    this.receipts = report.receipts;
  }
}

type Logger = { info(message: string, detail?: unknown): void; warn(message: string, detail?: unknown): void; error(message: string, detail?: unknown): void };

type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

function abortError(): Error {
  const error = new Error("发送已取消");
  error.name = "AbortError";
  return error;
}

/** 可被取消信号打断的等待；默认用 setTimeout，测试可注入替身。 */
function defaultWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { cleanup(); reject(abortError()); };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function classifyFailure(error: any, signal?: AbortSignal): "failed" | "unknown" | "cancelled" {
  if (signal?.aborted || error?.name === "AbortError") return "cancelled";
  // 平台明确拒绝（HTTP 4xx/5xx 或业务 code）说明这一段没有送达；其余网络错误无法判断。
  if (error instanceof ApiError) return "failed";
  return "unknown";
}

function failureText(report: DeliveryReport, reason: string): string {
  const total = report.total;
  const sent = report.sent;
  if (report.status === "cancelled") {
    return "回复已取消：" + sent + "/" + total + " 段已确认送达，剩余 " + (total - sent) + " 段未发送。";
  }
  if (report.status === "failed") {
    return "发送失败：第 1/" + total + " 段被平台拒绝（" + reason + "），没有发送任何内容。";
  }
  if (report.status === "partial") {
    return "发送中断：" + sent + "/" + total + " 段已确认送达，第 " + (sent + 1) + " 段被平台拒绝（" + reason + "）。未自动重试，剩余分段未发送。";
  }
  return "发送结果未知：第 " + (sent + 1) + "/" + total + " 段网络中断或超时（" + reason + "），" +
    (sent ? "前 " + sent + " 段已确认送达。" : "该段可能已送达。") + "未自动重试，避免重复发送。";
}

type Options = {
  api: Api;
  settings(): Settings;
  signal?: AbortSignal;
  logger?: Logger;
  now?: () => number;
  wait?: Wait;
};

export type OutgoingMessage = { peer: string; text: string; replyTo?: string; deliveryId?: string };

export class Outbound {
  #api: Api;
  #settings: () => Settings;
  #signal: AbortSignal | undefined;
  #logger: Logger | undefined;
  #now: () => number;
  #wait: Wait;
  #windows = new Map<string, { at: number; used: number }>();
  #lastByPeer = new Map<string, string>();
  #lastDelivery: DeliveryReport | null = null;

  constructor(options: Options) {
    this.#api = options.api;
    this.#settings = options.settings;
    this.#signal = options.signal;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
    this.#wait = options.wait ?? defaultWait;
  }

  /** 入站时登记窗口起点，出站时用它判断被动回复是否仍然有效。 */
  noteIncoming(peer: string, eventId: string): void {
    if (!eventId) return;
    this.#prune();
    this.#windows.set(eventId, { at: this.#now(), used: 0 });
    this.#lastByPeer.set(peer, eventId);
    if (this.#lastByPeer.size > 500) {
      const oldest = this.#lastByPeer.keys().next().value;
      if (oldest !== undefined) this.#lastByPeer.delete(oldest);
    }
  }

  async send(message: OutgoingMessage, options?: { signal?: AbortSignal }): Promise<void> {
    const text = typeof message.text === "string" ? message.text : "";
    if (!text.trim()) return;
    const target = parsePeer(message.peer);
    if (!target) throw new Error("peer 格式无效：" + message.peer);
    const settings = this.#settings();
    const signal = options?.signal ?? this.#signal;
    const segmented = settings.segmentEnabled &&
      (target.kind === "direct" ? settings.segmentDirect : settings.segmentGroup);
    const chunks = segmented
      ? segmentText({
        text,
        maxChars: Math.min(settings.segmentMaxChars, settings.maxChars),
        minChars: settings.segmentMinChars,
        delimiters: settings.segmentDelimiters,
      })
      : splitText(text, settings.maxChars);
    await this.#deliver(message, target, (msgId, seq) => ({ msg_type: 0, content: "", ...(msgId ? { msg_id: msgId, msg_seq: seq } : {}) }), chunks, { segmented, signal });
  }

  /** 富媒体：先按 URL 上传拿 file_info，再用 msg_type=7 发送。 */
  async sendImage(peer: string, url: string, replyTo?: string): Promise<void> {
    const target = parsePeer(peer);
    if (!target) throw new Error("peer 格式无效：" + peer);
    const fileType = fileTypeOf(url);
    const fileInfo = target.kind === "direct"
      ? await this.#api.uploadDirectFile(target.user, { file_type: fileType, url }, this.#signal)
      : await this.#api.uploadGroupFile(target.group, { file_type: fileType, url }, this.#signal);
    if (!fileInfo) throw new Error("上传富媒体失败：没有拿到 file_info");
    await this.#deliver({ peer, text: "[image]", replyTo }, target, (msgId, seq) => ({
      msg_type: 7,
      media: { file_info: fileInfo },
      ...(msgId ? { msg_id: msgId, msg_seq: seq } : {}),
    }), [""], { segmented: false, signal: this.#signal });
  }

  /** 最近一次文本/图片发送的逐段回执，供状态页与排查使用。 */
  lastDelivery(): DeliveryReport | null {
    return this.#lastDelivery;
  }

  async #deliver(
    message: OutgoingMessage,
    target: Peer,
    build: (msgId: string, seq: number) => Record<string, unknown>,
    chunks: string[],
    options: { segmented: boolean; signal?: AbortSignal },
  ): Promise<void> {
    const settings = this.#settings();
    const limit = target.kind === "direct" ? DIRECT_REPLY_LIMIT : GROUP_REPLY_LIMIT;
    let msgId = message.replyTo || this.#lastByPeer.get(message.peer) || "";
    const known = msgId ? this.#windows.get(msgId) : undefined;
    if (msgId && known && (this.#now() - known.at > PASSIVE_WINDOW_MS || known.used >= limit)) {
      if (!settings.allowActiveMessage) {
        throw new Error("被动回复窗口已结束（60 分钟内最多 " + limit + " 次）；如需继续发送，请在插件设置里开启主动消息");
      }
      this.#logger?.info("被动回复窗口已结束，改发主动消息", { peer: message.peer, used: known.used });
      msgId = "";
    }
    // 分段前先核对窗口余量：不够就整体改发主动消息，或在发送第一条之前失败，避免半截投递。
    if (msgId && chunks.length > 1) {
      const remaining = known ? Math.max(0, limit - known.used) : limit;
      if (chunks.length > remaining) {
        if (!settings.allowActiveMessage) {
          throw new Error("分段后需要 " + chunks.length + " 条消息，被动回复窗口只剩 " + remaining + " 条；请减少分段或开启主动消息");
        }
        this.#logger?.info("分段超出被动回复窗口，整批改发主动消息", { peer: message.peer, chunks: chunks.length, remaining });
        msgId = "";
      }
    }
    const interval = options.segmented ? Math.max(0, settings.segmentIntervalMs) : 0;
    const receipts: SegmentReceipt[] = [];
    const at = () => new Date(this.#now()).toISOString();
    const signal = options.signal;
    const finish = (status: DeliveryStatus): DeliveryReport => {
      const sent = receipts.filter((item) => item.status === "sent").length;
      return {
        peer: message.peer,
        at: at(),
        total: chunks.length,
        sent,
        status,
        segmented: options.segmented,
        receipts: receipts.slice(),
      };
    };
    const fillSkipped = () => {
      while (receipts.length < chunks.length) {
        const index = receipts.length;
        receipts.push({ index: index + 1, total: chunks.length, chars: chunks[index].length, status: "skipped", msgId, seq: 0, at: at() });
      }
    };
    const fail = (status: DeliveryStatus, reason: string): never => {
      fillSkipped();
      const report = finish(status);
      this.#lastDelivery = report;
      const messageText = failureText(report, reason);
      this.#logger?.warn(messageText, { peer: message.peer, sent: report.sent, total: report.total, status });
      throw new SegmentDeliveryError(messageText, report);
    };
    for (let index = 0; index < chunks.length; index += 1) {
      if (signal?.aborted) fail("cancelled", "发送已取消");
      const seq = msgId ? this.#nextSeq(msgId) : 0;
      const body = build(msgId, seq);
      body.content = chunks[index];
      try {
        if (target.kind === "direct") await this.#api.sendDirectMessage(target.user, body, signal);
        else await this.#api.sendGroupMessage(target.group, body, signal);
        receipts.push({ index: index + 1, total: chunks.length, chars: chunks[index].length, status: "sent", msgId, seq, at: at() });
        this.#logger?.info("已发送第 " + (index + 1) + "/" + chunks.length + " 段", { peer: message.peer, msgId, seq, chars: chunks[index].length });
      } catch (error: any) {
        const kind = classifyFailure(error, signal);
        const reason = String(error?.message ?? error);
        receipts.push({
          index: index + 1, total: chunks.length, chars: chunks[index].length,
          status: kind === "cancelled" ? "skipped" : kind, msgId, seq, error: reason, at: at(),
        });
        if (kind === "cancelled") fail("cancelled", reason);
        const sent = receipts.filter((item) => item.status === "sent").length;
        fail(kind === "failed" ? (sent ? "partial" : "failed") : "unknown", reason);
      }
      if (index < chunks.length - 1 && interval > 0) {
        try { await this.#wait(interval, signal); }
        catch (error: any) { fail("cancelled", String(error?.message ?? error)); }
      }
    }
    const report = finish("sent");
    this.#lastDelivery = report;
  }

  #nextSeq(msgId: string): number {
    this.#prune();
    const entry = this.#windows.get(msgId) ?? { at: this.#now(), used: 0 };
    entry.used += 1;
    this.#windows.set(msgId, entry);
    return entry.used;
  }

  #prune() {
    if (this.#windows.size <= 500) return;
    const now = this.#now();
    for (const [key, value] of this.#windows) {
      if (now - value.at > PASSIVE_WINDOW_MS) this.#windows.delete(key);
      if (this.#windows.size <= 300) break;
    }
  }

  /** 当前窗口状态，供设置页与工具展示。 */
  window(peer: string): { msgId: string; used: number; remaining: number; expiresAt: number } | null {
    const msgId = this.#lastByPeer.get(peer);
    if (!msgId) return null;
    const entry = this.#windows.get(msgId);
    if (!entry) return null;
    const target = parsePeer(peer);
    const limit = target?.kind === "direct" ? DIRECT_REPLY_LIMIT : GROUP_REPLY_LIMIT;
    return { msgId, used: entry.used, remaining: Math.max(0, limit - entry.used), expiresAt: entry.at + PASSIVE_WINDOW_MS };
  }
}
