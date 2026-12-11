/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { ChannelImage } from "./types.ts";
import type { Incoming } from "./events.ts";
import { Dedupe, normalize } from "./events.ts";
import type { Settings } from "./config.ts";

/** 单张图片上限 4 MiB、单轮 16 张，与主干渠道契约一致。 */
export const IMAGE_LIMIT_BYTES = 4 * 1024 * 1024;
export const IMAGE_LIMIT_COUNT = 16;

export type ImageBytes = { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Uint8Array };

/** 按魔数判断真实类型：声明和内容不一致时以内容为准。 */
export function sniffImage(bytes: Uint8Array): ImageBytes["mimeType"] | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

type Logger = { info(message: string, detail?: unknown): void; warn(message: string, detail?: unknown): void };

export type InboundOptions = {
  settings(): Settings;
  receive(message: { peer: string; sender: string; senderProfile?: { nickname?: string; remark?: string }; messageId: string; text: string; images?: ChannelImage[] }, options?: { signal?: AbortSignal }): Promise<unknown>;
  peerOf(incoming: Incoming): string;
  noteIncoming?(peer: string, eventId: string): void;
  download?(url: string, signal?: AbortSignal): Promise<Uint8Array | null>;
  onEvent?(incoming: Incoming): void;
  signal?: AbortSignal;
  logger?: Logger;
};

export class Inbound {
  #options: InboundOptions;
  #dedupe = new Dedupe();

  constructor(options: InboundOptions) {
    this.#options = options;
  }

  /** 处理一条网关事件；返回是否真的进入了主干。 */
  async accept(type: string, data: any): Promise<boolean> {
    const incoming = normalize(type, data);
    if (!incoming) return false;
    if (!this.#dedupe.first(incoming.eventId)) return false;
    const settings = this.#options.settings();
    if (incoming.kind === "direct" && !settings.direct) return false;
    if (incoming.kind === "group" && !settings.group) return false;
    if (settings.allowUsers.length && !settings.allowUsers.includes(incoming.userId)) {
      this.#options.logger?.info("忽略不在用户白名单内的消息", { user: incoming.userId.slice(0, 8) });
      return false;
    }
    if (incoming.kind === "group" && settings.allowGroups.length && !settings.allowGroups.includes(incoming.groupId)) {
      this.#options.logger?.info("忽略不在群白名单内的消息", { group: incoming.groupId.slice(0, 8) });
      return false;
    }
    const images = await this.#images(incoming);
    // 宿主只接受「有正文」或「有图片」的消息；两者都没有时直接交给宿主会被拒绝。
    if (!incoming.text.trim() && images.length === 0) {
      this.#options.logger?.warn("消息没有可用正文或图片，已忽略", { eventId: incoming.eventId });
      return false;
    }
    this.#options.onEvent?.(incoming);
    const peer = this.#options.peerOf(incoming);
    this.#options.noteIncoming?.(peer, incoming.eventId);
    await this.#options.receive({
      peer,
      sender: incoming.userId,
      ...(incoming.username || incoming.nickname ? { senderProfile: {
        ...(incoming.username ? { nickname: incoming.username } : {}),
        ...(incoming.nickname ? { remark: incoming.nickname } : {}),
      } } : {}),
      messageId: incoming.eventId,
      text: incoming.text,
      ...(images.length ? { images } : {}),
    }, this.#options.signal ? { signal: this.#options.signal } : undefined);
    return true;
  }

  async #images(incoming: Incoming): Promise<ChannelImage[]> {
    const download = this.#options.download;
    if (!download) return [];
    const candidates = incoming.attachments.filter((item) => item.contentType.startsWith("image/")).slice(0, IMAGE_LIMIT_COUNT);
    const images: ChannelImage[] = [];
    for (const item of candidates) {
      try {
        const bytes = await download(item.url, this.#options.signal);
        if (!bytes || bytes.length === 0) continue;
        if (bytes.length > IMAGE_LIMIT_BYTES) {
          this.#options.logger?.info("忽略超过 4 MiB 的图片", { size: bytes.length });
          continue;
        }
        const mimeType = sniffImage(bytes);
        if (!mimeType) {
          this.#options.logger?.info("忽略不受支持的图片格式", { contentType: item.contentType });
          continue;
        }
        images.push({ type: "image", mimeType, data: bytes });
      } catch (error: any) {
        this.#options.logger?.warn("下载图片失败：" + String(error?.message ?? error));
      }
    }
    return images;
  }
}
