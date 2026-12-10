/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** QQ 开放平台 access_token：缓存、提前刷新、并发单飞。 */

export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{
  status?: number;
  ok?: boolean;
  text(): Promise<string>;
}>;

export const TOKEN_URL = "https://api.bot.qq.com/app/getAppAccessToken";
/** 到期前 60 秒内取新凭证；平台保证旧凭证在这 60 秒内仍然有效。 */
export const REFRESH_AHEAD_MS = 60_000;

export class AuthError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

type Options = {
  appId: string;
  appSecret: string;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
};

export class TokenSource {
  #appId: string;
  #appSecret: string;
  #fetch: FetchLike;
  #now: () => number;
  #timeoutMs: number;
  #value = "";
  #expiresAt = 0;
  #pending: Promise<string> | null = null;
  #generation = 0;

  constructor(options: Options) {
    this.#appId = options.appId;
    this.#appSecret = options.appSecret;
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? 15000;
  }

  get appId() { return this.#appId; }

  /** 凭证变更时调用：丢弃缓存与进行中的请求，下一次 get 必然重新登录。 */
  update(appId: string, appSecret: string) {
    if (appId === this.#appId && appSecret === this.#appSecret) return;
    this.#appId = appId;
    this.#appSecret = appSecret;
    this.#value = "";
    this.#expiresAt = 0;
    this.#generation += 1;
  }

  /** 有效令牌；force 表示立即刷新（收到 401 时使用）。 */
  async get(force = false): Promise<string> {
    if (!force && this.#value && this.#now() < this.#expiresAt - REFRESH_AHEAD_MS) return this.#value;
    if (this.#pending) return this.#pending;
    const generation = this.#generation;
    const pending = this.#refresh(generation).finally(() => {
      if (this.#pending === pending) this.#pending = null;
    });
    this.#pending = pending;
    return pending;
  }

  async #refresh(generation: number): Promise<string> {
    if (!this.#appId || !this.#appSecret) throw new AuthError("缺少 AppID 或 AppSecret");
    const response = await this.#fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: this.#appId, clientSecret: this.#appSecret }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    const payload = await readJson(response);
    // 业务错误通过响应体 code 返回，HTTP 状态可能仍是 200。
    if (typeof payload?.code === "number") {
      throw new AuthError(String(payload.message ?? "获取 access_token 失败"), payload.code);
    }
    const token = typeof payload?.access_token === "string" ? payload.access_token : "";
    if (!token) throw new AuthError("获取 access_token 失败：响应缺少 access_token");
    if (generation === this.#generation) {
      const seconds = Number(payload?.expires_in);
      const lifetime = Number.isFinite(seconds) && seconds > 120 ? seconds * 1000 : 7200_000;
      this.#value = token;
      this.#expiresAt = this.#now() + lifetime;
    }
    return token;
  }
}

export async function readJson(response: { text(): Promise<string> }): Promise<any> {
  const text = await response.text();
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { return { message: text.slice(0, 300) }; }
}
