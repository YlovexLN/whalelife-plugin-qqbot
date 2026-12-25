/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./src/context.ts";
import { Bot } from "./src/bot.ts";
import { CONFIG_FILE, DEFAULTS, sanitize, type Settings } from "./src/config.ts";
import { DeliveryLedgers, countsOf } from "./src/delivery-ledger.ts";
import type { MediaSource } from "./src/media.ts";
import { registerSettingsPage } from "./src/page.ts";
import { registerTools } from "./src/tools.ts";

/** 插件入口：读配置 → 注册渠道 → 启动网关 → 挂页面、工具与服务。 */
export async function apply(ctx: PluginContext): Promise<void> {
  let raw: unknown = DEFAULTS;
  try { raw = await ctx.config.read<Partial<Settings>>(CONFIG_FILE); }
  catch (error: any) { ctx.logger.info("尚未保存过配置，使用默认值", { error: String(error?.message ?? error) }); }

  // 账本只经宿主公开的插件配置读写落盘；保留条数跟随当前设置。
  let botRef: Bot | null = null;
  const ledgers = new DeliveryLedgers({
    read: (file) => ctx.config.read(file),
    save: (file, value) => ctx.config.save(file, value),
  }, () => botRef?.settings.deliveryRetention ?? DEFAULTS.deliveryRetention);

  const bot = new Bot({
    settings: sanitize(raw),
    save: (next) => ctx.config.save(CONFIG_FILE, next),
    channels: ctx.channels as any,
    logger: ctx.logger,
    signal: ctx.signal,
    ledger: ledgers,
  });
  botRef = bot;

  ctx.effect(() => () => bot.stop());


  ctx.provide("qqbot", {
    apiVersion: "1.0.0",
    status: () => bot.status(),
    sendText: (peer: string, text: string) => bot.sendText(peer, text),
    sendImage: (peer: string, source: string | MediaSource) => bot.sendImage(peer, source),
    /** 未完成的投递摘要（不含正文）。 */
    listDeliveries: async () => (await bot.pendingDeliveries()).map((ledger) => ({
      deliveryId: ledger.deliveryId,
      peer: ledger.peer,
      createdAt: ledger.createdAt,
      updatedAt: ledger.updatedAt,
      ...countsOf(ledger),
    })),
    /** 逐段状态；正文会随明细返回，调用方按资料处理。 */
    deliveryDetail: async (deliveryId: string) => {
      const ledger = await ledgers.load(String(deliveryId ?? ""));
      if (!ledger) return null;
      return {
        deliveryId: ledger.deliveryId,
        peer: ledger.peer,
        createdAt: ledger.createdAt,
        updatedAt: ledger.updatedAt,
        ...countsOf(ledger),
        parts: ledger.texts.map((text, index) => ({
          index: index + 1,
          text,
          state: ledger.parts[index]?.state ?? "not_sent",
          messageId: ledger.parts[index]?.messageId,
          error: ledger.parts[index]?.error,
        })),
      };
    },
    /** 显式续发：只补发未发送的段；有未知段时抛错拒绝。 */
    resumeDelivery: (deliveryId: string) => bot.resumeDelivery(String(deliveryId ?? "")),
  });

  registerTools(ctx, bot);
  registerSettingsPage(ctx, bot);
  await bot.start();
  // 账本清理延迟到启动 60 秒后再做（未超保留上限时 prune 内部直接短路，不读账本文件），不占用冷启动资源。
  const pruneTimer = setTimeout(() => { void ledgers.prune().catch(() => undefined); }, 60_000);
  pruneTimer.unref?.();
  ctx.effect(() => () => clearTimeout(pruneTimer));
  ctx.logger.info("QQ 官方机器人已启动", { account: bot.account });
}
