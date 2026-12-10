/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { Settings } from "./config.ts";

/** 事件订阅 Intents 位；本插件只用群/单聊那一位。 */
export const INTENT_GROUP_AND_C2C = 1 << 25;
/** 频道 @ 消息（本期不订阅，保留常量方便以后扩展）。 */
export const INTENT_PUBLIC_GUILD_MESSAGES = 1 << 30;

export function intentsFor(settings: Pick<Settings, "direct" | "group">): number {
  return settings.direct || settings.group ? INTENT_GROUP_AND_C2C : 0;
}

export type Attachment = {
  url: string;
  contentType: string;
  size: number;
  filename: string;
};

export type Incoming = {
  kind: "direct" | "group";
  /** 事件 ID，同时是被动回复用的 msg_id。 */
  eventId: string;
  userId: string;
  groupId: string;
  username: string;
  nickname: string;
  text: string;
  attachments: Attachment[];
  timestamp: string;
};

function pickString(value: unknown, max = 400): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function attachmentsOf(data: any): Attachment[] {
  const list = Array.isArray(data?.attachments) ? data.attachments : [];
  const result: Attachment[] = [];
  for (const item of list) {
    const url = pickString(item?.url, 2000);
    if (!url) continue;
    result.push({
      url,
      contentType: pickString(item?.content_type, 100).toLowerCase(),
      size: Number.isFinite(Number(item?.size)) ? Number(item.size) : 0,
      filename: pickString(item?.filename, 200),
    });
  }
  return result;
}

/** 把平台事件收敛成统一入站消息；不认识的事件返回 null。 */
export function normalize(type: string, data: any): Incoming | null {
  if (type === "C2C_MESSAGE_CREATE") {
    const userId = pickString(data?.author?.user_openid) || pickString(data?.author?.id);
    const eventId = pickString(data?.id);
    if (!userId || !eventId) return null;
    return {
      kind: "direct",
      eventId,
      userId,
      groupId: "",
      username: pickString(data?.author?.username, 100),
      nickname: "",
      text: typeof data?.content === "string" ? data.content : "",
      attachments: attachmentsOf(data),
      timestamp: pickString(data?.timestamp, 64),
    };
  }
  if (type === "GROUP_AT_MESSAGE_CREATE") {
    const userId = pickString(data?.author?.member_openid) || pickString(data?.author?.id);
    const groupId = pickString(data?.group_openid);
    const eventId = pickString(data?.id);
    if (!userId || !groupId || !eventId) return null;
    return {
      kind: "group",
      eventId,
      userId,
      groupId,
      username: pickString(data?.author?.username, 100),
      nickname: pickString(data?.author?.member_nickname, 100),
      text: typeof data?.content === "string" ? data.content : "",
      attachments: attachmentsOf(data),
      timestamp: pickString(data?.timestamp, 64),
    };
  }
  return null;
}

/** 平台会重复推送同一事件，按事件 ID 做有界去重。 */
export class Dedupe {
  #seen = new Map<string, number>();
  #limit: number;
  #now: () => number;

  constructor(limit = 500, now: () => number = Date.now) {
    this.#limit = limit;
    this.#now = now;
  }

  /** 首次出现返回 true；重复返回 false。 */
  first(id: string): boolean {
    if (!id) return true;
    if (this.#seen.has(id)) return false;
    this.#seen.set(id, this.#now());
    if (this.#seen.size > this.#limit) {
      const oldest = this.#seen.keys().next().value;
      if (oldest !== undefined) this.#seen.delete(oldest);
    }
    return true;
  }

  get size() { return this.#seen.size; }
}
