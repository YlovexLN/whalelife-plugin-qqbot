/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** QQ 开放平台网关：Hello → Identify/Resume → 心跳 → 事件；断线按错误码分流重连。 */

export type SocketLike = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: any) => void): void;
};

export type SocketFactory = (url: string) => SocketLike;

export type GatewayStatus = "idle" | "connecting" | "online" | "reconnecting" | "stopped" | "error";

export type Timers = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

export const DEFAULT_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type Logger = { info(message: string, detail?: unknown): void; warn(message: string, detail?: unknown): void };

export type GatewayOptions = {
  api: { gatewayBot(signal?: AbortSignal): Promise<{ url: string; shards: number }> };
  token(): Promise<string>;
  intents: number;
  makeSocket?: SocketFactory;
  signal?: AbortSignal;
  reconnectMaxMs?: number;
  timers?: Timers;
  now?: () => number;
  random?: () => number;
  logger?: Logger;
  onEvent?(type: string, data: any, seq: number): void;
  onStatus?(status: GatewayStatus, detail?: string): void;
};

const FATAL_DOWN = 4914;
const FATAL_BANNED = 4915;
const NO_PERMISSION = 4013;
const NO_PERMISSION_ALT = 4014;
const INVALID_SESSION = 4006;
const BAD_SEQ = 4007;

export class Gateway {
  #options: GatewayOptions;
  #timers: Timers;
  #socket: SocketLike | null = null;
  #sessionId = "";
  #seq: number | null = null;
  #heartbeat: unknown = null;
  #retry: unknown = null;
  #attempt = 0;
  #status: GatewayStatus = "idle";
  #detail = "";
  #stopped = false;
  #authSent = false;

  constructor(options: GatewayOptions) {
    this.#options = options;
    this.#timers = options.timers ?? DEFAULT_TIMERS;
  }

  get status(): GatewayStatus { return this.#status; }
  get detail(): string { return this.#detail; }
  get sessionId(): string { return this.#sessionId; }

  async start(): Promise<void> {
    if (this.#stopped) return;
    const signal = this.#options.signal;
    if (signal) {
      if (signal.aborted) { this.#stopped = true; return; }
      signal.addEventListener("abort", () => this.stop(), { once: true });
    }
    await this.#connect();
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#clearTimers();
    const socket = this.#socket;
    this.#socket = null;
    try { socket?.close(1000, "plugin stopped"); } catch { /* 已断开 */ }
    this.#set("stopped", "插件已停止");
  }

  #clearTimers() {
    if (this.#heartbeat !== null) { this.#timers.clear(this.#heartbeat); this.#heartbeat = null; }
    if (this.#retry !== null) { this.#timers.clear(this.#retry); this.#retry = null; }
  }

  #set(status: GatewayStatus, detail = "") {
    if (this.#status === status && this.#detail === detail) return;
    this.#status = status;
    this.#detail = detail;
    this.#options.onStatus?.(status, detail);
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    this.#set(this.#attempt > 0 ? "reconnecting" : "connecting");
    let url = "";
    try {
      url = (await this.#options.api.gatewayBot(this.#options.signal)).url;
    } catch (error: any) {
      this.#options.logger?.warn("获取网关地址失败：" + String(error?.message ?? error));
      this.#scheduleRetry();
      return;
    }
    if (this.#stopped) return;
    const factory = this.#options.makeSocket ?? ((target: string) => new WebSocket(target) as unknown as SocketLike);
    let socket: SocketLike;
    try {
      socket = factory(url);
    } catch (error: any) {
      this.#options.logger?.warn("建立 WebSocket 失败：" + String(error?.message ?? error));
      this.#scheduleRetry();
      return;
    }
    this.#socket = socket;
    this.#authSent = false;
    socket.addEventListener("open", () => { if (this.#socket === socket) this.#set(this.#attempt > 0 ? "reconnecting" : "connecting", "已连接，等待 Hello"); });
    socket.addEventListener("message", (event: any) => {
      if (this.#socket !== socket) return;
      this.#handle(typeof event?.data === "string" ? event.data : String(event?.data ?? ""));
    });
    socket.addEventListener("error", () => { /* 随后必然触发 close */ });
    socket.addEventListener("close", (event: any) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#onClose(Number(event?.code) || 0);
    });
  }

  #handle(raw: string) {
    let payload: any;
    try { payload = JSON.parse(raw); }
    catch (error) { this.#options.logger?.warn("网关返回了无法解析的数据"); return; }
    const op = Number(payload?.op);
    if (op === 10) {
      const interval = Number(payload?.d?.heartbeat_interval);
      this.#startHeartbeat(Number.isFinite(interval) && interval >= 1000 ? interval : 45000);
      void this.#authenticate();
      return;
    }
    if (op === 11) return;
    if (op === 7) { this.#reconnect(); return; }
    if (op === 9) { this.#sessionId = ""; this.#reconnect(); return; }
    if (op !== 0) return;
    const type = typeof payload?.t === "string" ? payload.t : "";
    const seq = Number(payload?.s);
    if (Number.isFinite(seq)) this.#seq = seq;
    if (type === "READY") {
      this.#sessionId = typeof payload?.d?.session_id === "string" ? payload.d.session_id : "";
      this.#attempt = 0;
      this.#set("online");
      return;
    }
    if (type === "RESUMED") {
      this.#attempt = 0;
      this.#set("online");
      return;
    }
    if (!type) return;
    try { this.#options.onEvent?.(type, payload?.d, Number.isFinite(seq) ? seq : 0); }
    catch (error: any) { this.#options.logger?.warn("事件处理失败：" + String(error?.message ?? error)); }
  }

  #startHeartbeat(interval: number) {
    if (this.#heartbeat !== null) this.#timers.clear(this.#heartbeat);
    this.#heartbeat = this.#timers.set(() => {
      this.#heartbeat = null;
      if (this.#stopped || !this.#socket) return;
      try { this.#socket.send(JSON.stringify({ op: 1, d: this.#seq })); }
      catch { /* 连接已断，交由 close 处理 */ }
      this.#startHeartbeat(interval);
    }, interval);
  }

  async #authenticate(): Promise<void> {
    if (this.#authSent || !this.#socket) return;
    this.#authSent = true;
    let token: string;
    try { token = await this.#options.token(); }
    catch (error: any) {
      this.#set("error", "获取凭证失败：" + String(error?.message ?? error));
      this.#closeSocket(4001);
      return;
    }
    if (this.#stopped || !this.#socket) return;
    const payload = this.#sessionId
      ? { op: 6, d: { token: "QQBot " + token, session_id: this.#sessionId, seq: this.#seq } }
      : { op: 2, d: {
        token: "QQBot " + token,
        intents: this.#options.intents,
        shard: [0, 1],
        properties: { $os: globalThis.process?.platform ?? "linux", $browser: "whalelife", $device: "whalelife" },
      } };
    try { this.#socket.send(JSON.stringify(payload)); }
    catch { /* close 会接管 */ }
  }

  #closeSocket(code: number) {
    const socket = this.#socket;
    this.#socket = null;
    try { socket?.close(code); } catch { /* 已断开 */ }
  }

  #reconnect() {
    if (this.#stopped) return;
    this.#clearTimers();
    this.#closeSocket(4000);
    this.#scheduleRetry();
  }

  #scheduleRetry() {
    if (this.#stopped || this.#retry !== null) return;
    const max = this.#options.reconnectMaxMs ?? 60000;
    const random = this.#options.random ?? Math.random;
    const base = Math.min(max, 1000 * Math.pow(2, Math.min(this.#attempt, 10)));
    const delay = Math.max(200, Math.round(base * (0.8 + random() * 0.4)));
    this.#attempt += 1;
    this.#set("reconnecting", "将在 " + delay + " 毫秒后重连");
    this.#retry = this.#timers.set(() => {
      this.#retry = null;
      void this.#connect();
    }, delay);
  }

  #onClose(code: number) {
    this.#clearTimers();
    if (this.#stopped) return;
    if (code === NO_PERMISSION || code === NO_PERMISSION_ALT) {
      this.#stopped = true;
      this.#set("error", "没有订阅该事件的权限（错误码 " + code + "）：请在开放平台申请群/C2C 消息权限后再启用");
      return;
    }
    if (code === FATAL_DOWN) {
      this.#stopped = true;
      this.#set("error", "机器人已下架，只能连接沙箱环境（4914）");
      return;
    }
    if (code === FATAL_BANNED) {
      this.#stopped = true;
      this.#set("error", "机器人已封禁，无法连接（4915）");
      return;
    }
    if (code === INVALID_SESSION || code === BAD_SEQ) this.#sessionId = "";
    this.#scheduleRetry();
  }
}
