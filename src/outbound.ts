/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { fileTypeOf, type Api } from "./api.ts";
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

/** 按字符数切分，优先在换行处断开，避免把一句话劈成两半。 */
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

type Logger = { info(message: string, detail?: unknown): void; warn(message: string, detail?: unknown): void; error(message: string, detail?: unknown): void };

type Options = {
  api: Api;
  settings(): Settings;
  signal?: AbortSignal;
  logger?: Logger;
  now?: () => number;
};

export type OutgoingMessage = { peer: string; text: string; replyTo?: string; deliveryId?: string };

export class Outbound {
  #api: Api;
  #settings: () => Settings;
  #signal: AbortSignal | undefined;
  #logger: Logger | undefined;
  #now: () => number;
  #windows = new Map<string, { at: number; used: number }>();
  #lastByPeer = new Map<string, string>();

  constructor(options: Options) {
    this.#api = options.api;
    this.#settings = options.settings;
    this.#signal = options.signal;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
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

  async send(message: OutgoingMessage): Promise<void> {
    const text = typeof message.text === "string" ? message.text : "";
    if (!text.trim()) return;
    const chunks = splitText(text, this.#settings().maxChars);
    await this.#deliver(message, (msgId, seq) => ({ msg_type: 0, content: "", ...(msgId ? { msg_id: msgId, msg_seq: seq } : {}) }), chunks);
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
    await this.#deliver({ peer, text: "[image]", replyTo }, (msgId, seq) => ({
      msg_type: 7,
      media: { file_info: fileInfo },
      ...(msgId ? { msg_id: msgId, msg_seq: seq } : {}),
    }), [""]);
  }

  async #deliver(message: OutgoingMessage, build: (msgId: string, seq: number) => Record<string, unknown>, chunks: string[]): Promise<void> {
    const target = parsePeer(message.peer);
    if (!target) throw new Error("peer 格式无效：" + message.peer);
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
    for (let index = 0; index < chunks.length; index += 1) {
      const seq = msgId ? this.#nextSeq(msgId) : 0;
      const body = build(msgId, seq);
      if (index < chunks.length) body.content = chunks[index];
      if (target.kind === "direct") await this.#api.sendDirectMessage(target.user, body, this.#signal);
      else await this.#api.sendGroupMessage(target.group, body, this.#signal);
    }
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
