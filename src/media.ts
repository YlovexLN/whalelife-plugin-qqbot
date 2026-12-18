/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { readFile, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { fileTypeOf } from "./api.ts";

/** 本地媒体单文件上限：内容要 base64 放进 JSON 请求体，过大的文件直接拒绝，避免拖垮插件进程与请求。 */
export const LOCAL_MEDIA_LIMIT_BYTES = 10 * 1024 * 1024;

/** 开放平台富媒体上传请求体：URL 与 file_data 二选一，file_type 为 1 图片 / 2 视频 / 3 语音 / 4 文件。 */
export type MediaUpload = { file_type: number; url?: string; file_data?: string };

/** 调用方可传公网 URL、本地路径或 base64/Uint8Array；字符串按 http(s) 或本地路径解释。 */
export type MediaSource = {
  url?: string;
  path?: string;
  data?: string | Uint8Array;
  name?: string;
  fileType?: number;
};

function limitText(limit: number): string {
  return limit % (1024 * 1024) === 0 ? `${limit / (1024 * 1024)} MiB` : `${limit} 字节`;
}

/** 从文件头魔数判断 QQ 富媒体的 file_type：1 图片、2 视频、3 语音；认不出返回 null。 */
export function sniffMediaType(bytes: Uint8Array): number | null {
  const starts = (sig: number[], offset = 0) => sig.every((value, index) => bytes[offset + index] === value);
  const text = (offset: number, value: string) => {
    if (bytes.length < offset + value.length) return false;
    for (let index = 0; index < value.length; index += 1)
      if (bytes[offset + index] !== value.charCodeAt(index)) return false;
    return true;
  };
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 1; // PNG
  if (starts([0xff, 0xd8, 0xff])) return 1; // JPEG
  if (text(0, "GIF87a") || text(0, "GIF89a")) return 1; // GIF
  if (text(0, "RIFF") && text(8, "WEBP")) return 1; // WebP
  if (text(0, "BM")) return 1; // BMP
  if (text(4, "ftyp")) return 2; // MP4
  if (text(0, "RIFF") && text(8, "WAVE")) return 3; // WAV
  if (text(0, "OggS")) return 3; // OGG
  if (text(0, "ID3")) return 3; // MP3（带 ID3 标签）
  if (text(0, "#!AMR")) return 3; // AMR
  if (text(0, "#!SILK") || (bytes[0] === 0x02 && text(1, "#!SILK"))) return 3; // SILK
  if (bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2)) return 3; // MP3 帧同步
  return null;
}

function normalizeType(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 4 ? value : null;
}

function mediaTypeOf(bytes: Uint8Array, name: string): number {
  return sniffMediaType(bytes) ?? (name ? fileTypeOf(name) : 4);
}

/** 解码 base64 文件内容（允许 data URL 前缀与空白）；超过上限或格式无效时抛错。 */
export function decodeBase64Media(input: string, limit = LOCAL_MEDIA_LIMIT_BYTES): Uint8Array {
  if (typeof input !== "string") throw new Error("file_data 必须是 base64 字符串");
  let text = input.trim();
  if (/^data:[^,]*;base64,/i.test(text)) text = text.slice(text.indexOf(",") + 1);
  text = text.replace(/\s+/g, "");
  if (!text) throw new Error("file_data 为空");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error("file_data 不是有效的 base64");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const estimated = Math.floor((text.length * 3) / 4) - padding;
  if (estimated > limit) throw new Error("本地文件超过 " + limitText(limit) + " 上限，无法发送");
  const bytes = Buffer.from(text, "base64");
  if (!bytes.length) throw new Error("file_data 为空");
  if (bytes.length > limit) throw new Error("本地文件超过 " + limitText(limit) + " 上限，无法发送");
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** 读取本地文件为字节；不存在、不是普通文件、为空或超限时抛错。 */
export async function readLocalMedia(path: string, limit = LOCAL_MEDIA_LIMIT_BYTES): Promise<Uint8Array> {
  if (typeof path !== "string" || !path.trim()) throw new Error("本地文件路径为空");
  const resolved = path.trim();
  let info: Stats;
  try { info = await stat(resolved); }
  catch (error: any) {
    if (error?.code === "ENOENT") throw new Error("本地文件不存在：" + resolved);
    throw new Error("读取本地文件失败：" + String(error?.message ?? error));
  }
  if (!info.isFile()) throw new Error("不是普通文件：" + resolved);
  if (info.size <= 0) throw new Error("本地文件为空：" + resolved);
  if (info.size > limit) throw new Error("本地文件超过 " + limitText(limit) + " 上限：" + resolved);
  const bytes = await readFile(resolved);
  if (!bytes.length) throw new Error("本地文件为空：" + resolved);
  if (bytes.length > limit) throw new Error("本地文件超过 " + limitText(limit) + " 上限：" + resolved);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** 把 URL、本地文件路径或 base64/Uint8Array 统一成开放平台富媒体上传请求体。 */
export async function prepareMediaUpload(source: string | MediaSource, options: { limit?: number } = {}): Promise<MediaUpload> {
  const limit = options.limit ?? LOCAL_MEDIA_LIMIT_BYTES;
  if (typeof source === "string") {
    const text = source.trim();
    if (!text) throw new Error("缺少媒体地址或本地路径");
    if (/^https?:\/\//i.test(text)) return { file_type: fileTypeOf(text), url: text };
    if (/^data:/i.test(text)) {
      const bytes = decodeBase64Media(text, limit);
      return { file_type: sniffMediaType(bytes) ?? 4, file_data: Buffer.from(bytes).toString("base64") };
    }
    const bytes = await readLocalMedia(text, limit);
    return { file_type: mediaTypeOf(bytes, text), file_data: Buffer.from(bytes).toString("base64") };
  }
  if (!source || typeof source !== "object") throw new Error("媒体来源无效");
  const explicit = normalizeType(source.fileType);
  if (typeof source.url === "string" && source.url.trim()) {
    const url = source.url.trim();
    if (!/^https?:\/\//i.test(url)) throw new Error("url 只支持 http(s) 地址");
    return { file_type: explicit ?? fileTypeOf(source.name?.trim() || url), url };
  }
  if (typeof source.path === "string" && source.path.trim()) {
    const path = source.path.trim();
    const bytes = await readLocalMedia(path, limit);
    return { file_type: explicit ?? mediaTypeOf(bytes, path), file_data: Buffer.from(bytes).toString("base64") };
  }
  if (source.data !== undefined) {
    let bytes: Uint8Array;
    if (typeof source.data === "string") bytes = decodeBase64Media(source.data, limit);
    else if (source.data instanceof Uint8Array) {
      if (source.data.length > limit) throw new Error("本地文件超过 " + limitText(limit) + " 上限，无法发送");
      bytes = source.data;
    } else throw new Error("data 必须是 base64 字符串或 Uint8Array");
    if (!bytes.length) throw new Error("媒体内容为空");
    return { file_type: explicit ?? mediaTypeOf(bytes, source.name ?? ""), file_data: Buffer.from(bytes).toString("base64") };
  }
  throw new Error("媒体来源必须提供 url、path 或 data");
}
