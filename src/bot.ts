/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { TokenSource } from "./auth.ts";
import { Api } from "./api.ts";
import { Gateway, type GatewayStatus, type SocketFactory } from "./gateway.ts";
import { Inbound } from "./inbound.ts";
import { Outbound, directPeer, groupPeer, type DeliveryReport, type OutgoingMessage } from "./outbound.ts";
import { countsOf, type DeliveryLedgers, type Ledger } from "./delivery-ledger.ts";
import { intentsFor } from "./events.ts";
import { credentials, sanitize, type Settings } from "./config.ts";
import type { MediaSource } from "./media.ts";
import type { ChannelImage } from "./types.ts";

const IMAGE_LIMIT_BYTES = 4 * 1024 * 1024;

type Logger = {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
};

export type TurnHandle = {
  id?: string;
  append(message: any): Promise<{ status: "accepted" | "duplicate" | "closed" | "full" | "cancelled"; messageId: string }>;
  closeInput(): Promise<void>;
  result(): Promise<unknown>;
};

type Handle = {
  dispose(): void;
  receive(message: any, options?: { signal?: AbortSignal }): Promise<unknown>;
  /** 宿主支持插话时提供：开一轮并允许后续补充并进同一轮。 */
  openTurn?(message: any, options?: { signal?: AbortSignal }): Promise<TurnHandle>;
};

type Registration = {
  id: string;
  name: string;
  account: string;
  permission: Settings["permission"];
  personaMode?: "active";
  send(message: any, options: { signal: AbortSignal }): Promise<void>;
};

export type Channels = {
  register(adapter: Registration): Handle;
  readonly supportsActivePersona?: true;
};

type BinaryFetch = (url: string, init?: Record<string, unknown>) => Promise<{
  status?: number;
  ok?: boolean;
  headers?: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type BotOptions = {
  settings: Settings;
  save(settings: Settings): Promise<void>;
  channels: Channels;
  logger: Logger;
  signal?: AbortSignal;
  now?: () => number;
  fetch?: BinaryFetch;
  makeSocket?: SocketFactory;
  timers?: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
  /** 逐段投递账本；缺失时发送照常，只是没有幂等与续发。 */
  ledger?: DeliveryLedgers;
  /** 休眠兼容模式：不注册渠道、不连接网关，仅提供发送能力与只读页面。 */
  hibernation?: boolean;
};

export type BotEvent = { at: string; kind: string; who: string; text: string; ok: boolean };

export type BotStatus = {
  enabled: boolean;
  configured: boolean;
  account: string;
  gateway: GatewayStatus;
  detail: string;
  intents: number;
  received: number;
  replied: number;
  failed: number;
  lastError: string;
  /** 最近一次发送的逐段回执；没有发送过时为 null。 */
  lastDelivery: DeliveryReport | null;
  events: BotEvent[];
};

/** 装配：凭证 → 接口 → 网关 → 入站/出站 → 渠道注册；设置变更时整体重建。 */
export class Bot {
  #options: BotOptions;
  #settings: Settings;
  #now: () => number;
  #tokens: TokenSource;
  #api: Api;
  #outbound: Outbound;
  #inbound: Inbound;
  #gateway: Gateway | null = null;
  #handle: Handle | null = null;
  #events: BotEvent[] = [];
  #received = 0;
  #replied = 0;
  #failed = 0;
  #lastError = "";
  #gatewayStatus: GatewayStatus = "idle";
  #gatewayDetail = "";
  #hibernation = false;
  #ledger: DeliveryLedgers | undefined;
  /** 每个会话在途的一轮；有它才能把补充并进同一轮，而不是排队到下一轮。 */
  #turns = new Map<string, { opening: Promise<TurnHandle>; live: boolean }>();
  /** 合并窗口里暂存的消息：窗口到期后合成一轮，避免连发变成多次回复。 */
  #buffered = new Map<string, { messages: any[]; options?: { signal?: AbortSignal }; timer: unknown }>();
  #timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

  constructor(options: BotOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#now = options.now ?? Date.now;
    this.#ledger = options.ledger;
    this.#hibernation = options.hibernation === true;
    if (this.#hibernation) this.#gatewayDetail = "休眠兼容模式：未连接 QQ 网关，仅提供发送工具与只读设置页";
    this.#timers = options.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    this.#tokens = new TokenSource({
      appId: this.#settings.appId,
      appSecret: this.#settings.appSecret,
      fetch: options.fetch as any,
      now: this.#now,
      timeoutMs: this.#settings.requestTimeoutMs,
    });
    this.#api = new Api({ tokens: this.#tokens, fetch: options.fetch as any });
    this.#outbound = new Outbound({
      api: this.#api,
      settings: () => this.#settings,
      signal: options.signal,
      logger: options.logger,
      now: this.#now,
      ...(options.ledger ? { ledger: options.ledger } : {}),
    });
    this.#inbound = new Inbound({
      settings: () => this.#settings,
      receive: async (message, receiveOptions) => await this.#dispatch(message, receiveOptions),
      peerOf: (incoming) => incoming.kind === "direct"
        ? directPeer(incoming.userId)
        : this.#settings.groupSession === "group"
          ? groupPeer(incoming.groupId)
          : groupPeer(incoming.groupId, incoming.userId),
      noteIncoming: (peer, eventId) => this.#outbound.noteIncoming(peer, eventId),
      download: (url, signal) => this.#download(url, signal),
      onEvent: (incoming) => {
        this.#received += 1;
        this.#log({ at: new Date(this.#now()).toISOString(), kind: incoming.kind, who: incoming.userId.slice(0, 10),
          text: incoming.text.slice(0, 80), ok: true });
      },
      signal: options.signal,
      logger: options.logger,
    });
  }

  get settings(): Settings { return this.#settings; }
  get account(): string { return this.#settings.appId || "unconfigured"; }

  /** 首次启动：同步注册渠道并检查凭证，网关网络握手放到后台，避免阻塞插件就绪。 */
  async start(): Promise<void> {
    if (this.#hibernation) return;
    this.#register();
    this.#startGateway();
  }

  /** 设置页保存后调用：写盘并整体重建，保证账号、权限、intents 都跟着变。 */
  async update(next: unknown): Promise<Settings> {
    if (this.#hibernation) throw new Error("休眠兼容模式为只读，请修改 data/config.json 后重载插件");
    const settings = sanitize(next);
    await this.#options.save(settings);
    this.#settings = settings;
    this.#tokens.update(settings.appId, settings.appSecret);
    this.#restart();
    return settings;
  }

  #restart() {
    this.#stopGateway();
    this.#register();
    this.#startGateway();
  }

  #register() {
    this.#closeTurns();
    try { this.#handle?.dispose(); } catch { /* 已释放 */ }
    this.#handle = null;
    const adapter: Registration = {
      id: "qqbot",
      name: "QQ 官方机器人",
      account: this.account,
      permission: this.#settings.permission,
      send: (message: any, options: { signal: AbortSignal }) => this.send(message, options),
    };
    if (this.#options.channels.supportsActivePersona) adapter.personaMode = "active";
    try { this.#handle = this.#options.channels.register(adapter); }
    catch (error: any) {
      this.#lastError = "注册渠道失败：" + String(error?.message ?? error);
      this.#options.logger.error(this.#lastError);
    }
  }

  #startGateway(): void {
    if (this.#hibernation) { this.#setStatus("idle", "休眠兼容模式：未连接 QQ 网关，仅提供发送工具与只读设置页"); return; }
    if (!this.#settings.enabled) { this.#setStatus("idle", "插件已停用"); return; }
    const check = credentials(this.#settings);
    if (!check.ok) { this.#setStatus("error", check.reason ?? "缺少凭证"); return; }
    const gateway = new Gateway({
      api: this.#api,
      token: () => this.#tokens.get(),
      intents: intentsFor(this.#settings),
      ...(this.#options.makeSocket ? { makeSocket: this.#options.makeSocket } : {}),
      ...(this.#options.signal ? { signal: this.#options.signal } : {}),
      reconnectMaxMs: this.#settings.reconnectMaxMs,
      ...(this.#options.timers ? { timers: this.#options.timers } : {}),
      now: this.#now,
      logger: this.#options.logger,
      onEvent: (type, data) => { void this.#onEvent(type, data); },
      onStatus: (status, detail) => this.#setStatus(status, detail ?? ""),
    });
    this.#gateway = gateway;
    // 获取 token 与网关地址需要多次网络往返，放到后台执行；失败由网关自身的退避重连处理。
    void gateway.start().catch((error: any) => {
      this.#options.logger.warn("QQ 网关启动失败：" + String(error?.message ?? error));
    });
  }

  #stopGateway() {
    const gateway = this.#gateway;
    this.#gateway = null;
    try { gateway?.stop(); } catch { /* 已停止 */ }
  }

  async #onEvent(type: string, data: any): Promise<void> {
    try { await this.#inbound.accept(type, data); }
    catch (error: any) {
      this.#failed += 1;
      this.#lastError = String(error?.message ?? error);
      this.#options.logger.error("处理 QQ 消息失败：" + this.#lastError);
    }
  }

  /** 渠道适配器的发送入口：文本按段落切分，图片走富媒体上传。 */
  async send(message: OutgoingMessage, options?: { signal?: AbortSignal; segment?: boolean }): Promise<void> {
    try {
      await this.#outbound.send(message, options);
      this.#replied += 1;
    } catch (error: any) {
      this.#failed += 1;
      this.#lastError = String(error?.message ?? error);
      throw error;
    }
  }

  /** 直接发送文本；是否分段由设置决定，调用方可用 segment:false 强制单条。 */
  async sendText(peer: string, text: string, options?: { segment?: boolean; signal?: AbortSignal }): Promise<void> {
    await this.send({ peer, text }, options);
  }

  /** 未完成的投递（有未发送段或结果未知段）。 */
  async pendingDeliveries(): Promise<Ledger[]> {
    const ledgers = this.#ledger;
    if (!ledgers) return [];
    const all = await ledgers.list();
    return all.filter((ledger) => {
      const counts = countsOf(ledger);
      return counts.notSent > 0 || counts.unknown > 0;
    });
  }

  /** 显式续发：只发送未完成的段，不重新生成、不重发已送达内容。 */
  async resumeDelivery(deliveryId: string, options?: { signal?: AbortSignal }): Promise<DeliveryReport> {
    return await this.#outbound.resume(deliveryId, options);
  }

  async sendImage(peer: string, source: string | MediaSource): Promise<void> {
    await this.#outbound.sendImage(peer, source);
  }

  status(): BotStatus {
    const check = credentials(this.#settings);
    return {
      enabled: this.#settings.enabled,
      configured: check.ok,
      account: this.account,
      gateway: this.#gatewayStatus,
      detail: this.#gatewayDetail,
      intents: intentsFor(this.#settings),
      received: this.#received,
      replied: this.#replied,
      failed: this.#failed,
      lastError: this.#lastError,
      lastDelivery: this.#outbound.lastDelivery(),
      events: [...this.#events],
    };
  }

  /**
   * 入站分发（插话开启时）：
   * 1. 本轮还在生成 → 立即 append 并进同一轮（等待只会错过窗口）；
   * 2. 没有在途轮 → 先压一个 interjectWindowMs 的合并窗口，窗口内连发的几条
   *    会合并成同一轮，避免「刚发完又补一句」变成两次回复；
   * 3. 窗口为 0 → 立即开轮，等同于旧行为。
   */
  async #dispatch(message: any, options?: { signal?: AbortSignal }): Promise<unknown> {
    const handle = this.#handle;
    if (!handle) return undefined;
    const peer = typeof message?.peer === "string" ? message.peer : "";
    if (!this.#settings.interject || !handle.openTurn || !peer) {
      // 开关被关掉时把攒着的先发出去，不能因为改配置把用户消息吞掉。
      if (peer) await this.#flush(peer);
      return await handle.receive(message, options);
    }
    const running = this.#turns.get(peer);
    if (running?.live) return await this.#append(peer, running, message, options, handle);

    const window = this.#settings.interjectWindowMs;
    if (window <= 0) return await this.#openTurn(peer, message, options);
    const buffered = this.#buffered.get(peer);
    const entry = buffered ?? { messages: [] as any[], options, timer: undefined as unknown };
    if (!buffered) this.#buffered.set(peer, entry);
    entry.messages.push(message);
    if (options) entry.options = options;
    this.#timers.clear(entry.timer);
    entry.timer = this.#timers.set(() => { void this.#flush(peer); }, window);
    return { status: "accepted", messageId: message?.messageId };
  }

  /** 把补充并进在途轮；宿主判为 closed/已满/抛错时改开新一轮。 */
  async #append(
    peer: string,
    running: { opening: Promise<TurnHandle>; live: boolean },
    message: any,
    options: { signal?: AbortSignal } | undefined,
    handle: Handle,
  ): Promise<unknown> {
    try {
      const turn = await running.opening;
      const appended = await turn.append(message);
      if (appended.status === "accepted" || appended.status === "duplicate") {
        this.#options.logger.info("插话：已并入当前轮", { peer: peer.slice(0, 16), status: appended.status });
        return appended;
      }
      this.#options.logger.info("插话未生效，改开新一轮", { peer: peer.slice(0, 16), status: appended.status });
    } catch (error: any) {
      // 例如群聊里换了发言人：宿主只允许同一发送者补充，这里退回新一轮。
      this.#options.logger.info("插话失败，改开新一轮", { peer: peer.slice(0, 16), error: String(error?.message ?? error) });
    }
    return await this.#openTurn(peer, message, options);
  }

  /** 合并窗口到期：开一轮，并把窗口内其余消息依次补进同一轮。 */
  async #flush(peer: string): Promise<void> {
    const entry = this.#buffered.get(peer);
    if (!entry) return;
    this.#buffered.delete(peer);
    this.#timers.clear(entry.timer);
    const handle = this.#handle;
    if (!handle || !entry.messages.length) return;
    const [first, ...rest] = entry.messages;
    const turn = await this.#openTurn(peer, first, entry.options);
    for (const next of rest) {
      if (turn) {
        try {
          const appended = await turn.append(next);
          if (appended.status === "accepted" || appended.status === "duplicate") {
            this.#options.logger.info("合并窗口：补充已并进同一轮", { peer: peer.slice(0, 16), status: appended.status });
            continue;
          }
        } catch (error: any) {
          this.#options.logger.info("合并窗口：补充未能并入，改走新一轮", { peer: peer.slice(0, 16), error: String(error?.message ?? error) });
        }
      }
      await handle.receive(next, entry.options).catch((error: any) => {
        this.#options.logger.warn("合并窗口：消息未能送达宿主", { peer: peer.slice(0, 16), error: String(error?.message ?? error) });
      });
    }
  }

  async #openTurn(peer: string, message: any, options?: { signal?: AbortSignal }): Promise<TurnHandle | undefined> {
    const handle = this.#handle;
    if (!handle?.openTurn) {
      await handle?.receive(message, options);
      return undefined;
    }
    let entry: { opening: Promise<TurnHandle>; live: boolean } | undefined;
    try {
      // 先登记在途轮，紧接着的补充才能等到同一个轮句柄。
      const opening = handle.openTurn(message, options);
      entry = { opening, live: true };
      this.#turns.set(peer, entry);
      const turn = await opening;
      const registered = entry;
      // 轮结束后清表，下一条消息才会开新的一轮。
      void turn.result().catch((error: any) => {
        this.#options.logger.info("插话轮结束（带错误）", { peer: peer.slice(0, 16), error: String(error?.message ?? error) });
      }).finally(() => { this.#forgetTurn(peer, registered); });
      return turn;
    } catch (error) {
      const current = this.#turns.get(peer);
      if (current) this.#forgetTurn(peer, current);
      this.#options.logger.info("开轮失败，退回宿主 receive", { peer: peer.slice(0, 16), error: String((error as any)?.message ?? error) });
      await handle.receive(message, options);
      return undefined;
    }
  }

  #forgetTurn(peer: string, entry: { opening: Promise<TurnHandle>; live: boolean }) {
    entry.live = false;
    if (this.#turns.get(peer) === entry) this.#turns.delete(peer);
  }

  /** 停用或重建渠道前：先放行窗口里攒着的消息，再关掉在途轮的输入。 */
  #closeTurns() {
    for (const peer of [...this.#buffered.keys()]) void this.#flush(peer);
    for (const [peer, entry] of this.#turns) {
      void entry.opening
        .then((turn) => turn.closeInput())
        .catch(() => undefined);
      this.#turns.delete(peer);
    }
  }

  stop(): void {
    this.#closeTurns();
    this.#stopGateway();
    try { this.#handle?.dispose(); } catch { /* 已释放 */ }
    this.#handle = null;
  }

  #setStatus(status: GatewayStatus, detail: string) {
    this.#gatewayStatus = status;
    this.#gatewayDetail = detail;
    this.#log({ at: new Date(this.#now()).toISOString(), kind: "status", who: "gateway",
      text: status + (detail ? "：" + detail : ""), ok: status !== "error" });
  }

  #log(event: BotEvent) {
    this.#events.push(event);
    if (this.#events.length > 20) this.#events.shift();
  }

  async #download(url: string, signal?: AbortSignal): Promise<Uint8Array | null> {
    // 与 TokenSource / Api 同一回落规则：生产入口不注入 fetch，默认走全局实现。
    const fetcher = this.#options.fetch ?? (globalThis.fetch as unknown as BinaryFetch | undefined);
    if (!fetcher) return null;
    const response = await fetcher(url, signal ? { signal } : {});
    const declared = Number(response.headers?.get?.("content-length") ?? 0);
    if (declared > IMAGE_LIMIT_BYTES) return null;
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.length > IMAGE_LIMIT_BYTES ? null : buffer;
  }
}

export type { ChannelImage };
