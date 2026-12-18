/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { readJson, type FetchLike, type TokenSource } from "./auth.ts";

export const API_BASE = "https://api.bot.qq.com";

/** 开放平台的业务错误：HTTP 可能仍是 200，真正的结论在响应体 code 里。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: number | undefined;
  constructor(message: string, status = 0, code?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type Options = {
  tokens: TokenSource;
  fetch?: FetchLike;
  base?: string;
  timeoutMs?: number;
};

/** 只封装本插件用到的接口：网关地址、单聊/群聊发送、富媒体上传。 */
export class Api {
  #tokens: TokenSource;
  #fetch: FetchLike;
  #base: string;
  #timeoutMs: number;

  constructor(options: Options) {
    this.#tokens = options.tokens;
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.#base = options.base ?? API_BASE;
    this.#timeoutMs = options.timeoutMs ?? 15000;
  }

  get base() { return this.#base; }

  async #request(method: string, path: string, body?: unknown, signal?: AbortSignal, retried = false): Promise<any> {
    const token = await this.#tokens.get(retried);
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const response = await this.#fetch(this.#base + path, {
      method,
      headers: {
        Authorization: "QQBot " + token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const status = response.status ?? 200;
    if (status === 401 && !retried) return this.#request(method, path, body, signal, true);
    const payload = await readJson(response);
    const businessCode = typeof payload?.code === "number" ? payload.code : undefined;
    if (status >= 400 || businessCode !== undefined) {
      const message = String(payload?.message ?? payload?.err_msg ?? ("接口返回 " + status));
      throw new ApiError(message, status, businessCode);
    }
    return payload;
  }

  /** 网关地址与建议分片数。 */
  async gatewayBot(signal?: AbortSignal): Promise<{ url: string; shards: number }> {
    const payload = await this.#request("GET", "/gateway/bot", undefined, signal);
    const url = typeof payload?.url === "string" ? payload.url : "";
    if (!url) throw new ApiError("网关接口没有返回可用地址");
    const shards = Number(payload?.shards);
    return { url, shards: Number.isFinite(shards) && shards > 0 ? shards : 1 };
  }

  sendDirectMessage(userOpenId: string, body: Record<string, unknown>, signal?: AbortSignal) {
    return this.#request("POST", "/v2/users/" + encodeURIComponent(userOpenId) + "/messages", body, signal);
  }

  sendGroupMessage(groupOpenId: string, body: Record<string, unknown>, signal?: AbortSignal) {
    return this.#request("POST", "/v2/groups/" + encodeURIComponent(groupOpenId) + "/messages", body, signal);
  }

  /** 富媒体上传（url 或 file_data 方式）：返回 file_info。单聊与群聊接口不互通。 */
  async uploadDirectFile(userOpenId: string, body: Record<string, unknown>, signal?: AbortSignal) {
    const payload = await this.#request("POST", "/v2/users/" + encodeURIComponent(userOpenId) + "/files", body, signal);
    return String(payload?.file_info ?? "");
  }

  async uploadGroupFile(groupOpenId: string, body: Record<string, unknown>, signal?: AbortSignal) {
    const payload = await this.#request("POST", "/v2/groups/" + encodeURIComponent(groupOpenId) + "/files", body, signal);
    return String(payload?.file_info ?? "");
  }
}

/** 1=图片 2=视频 3=语音 4=文件；用于富媒体上传的 file_type。 */
export function fileTypeOf(url: string): number {
  const path = (() => {
    try { return new URL(url).pathname.toLowerCase(); }
    catch { return url.toLowerCase(); }
  })();
  if (/\.(png|jpg|jpeg|gif|webp|bmp)$/.test(path)) return 1;
  if (/\.(mp4)$/.test(path)) return 2;
  if (/\.(silk|mp3|wav|ogg|amr)$/.test(path)) return 3;
  return 4;
}
