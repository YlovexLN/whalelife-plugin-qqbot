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
import type { ChannelImage } from "./types.ts";

const IMAGE_LIMIT_BYTES = 4 * 1024 * 1024;

type Logger = {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
};

type Handle = {
  dispose(): void;
  receive(message: any, options?: { signal?: AbortSignal }): Promise<unknown>;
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
  #ledger: DeliveryLedgers | undefined;

  constructor(options: BotOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#now = options.now ?? Date.now;
    this.#ledger = options.ledger;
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
      receive: async (message, receiveOptions) => this.#handle
        ? await this.#handle.receive(message, receiveOptions)
        : undefined,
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

  /** 首次启动：注册渠道（账号取决 AppID）+ 建立网关。 */
  async start(): Promise<void> {
    this.#register();
    await this.#startGateway();
  }

  /** 设置页保存后调用：写盘并整体重建，保证账号、权限、intents 都跟着变。 */
  async update(next: unknown): Promise<Settings> {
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
    void this.#startGateway();
  }

  #register() {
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

  async #startGateway(): Promise<void> {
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
    await gateway.start();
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

  /** 直接发送文本；工具与主动发送用 segment:false 保持单条。 */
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

  async sendImage(peer: string, url: string): Promise<void> {
    await this.#outbound.sendImage(peer, url);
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

  stop(): void {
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
