/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./src/context.ts";
import { Bot } from "./src/bot.ts";
import { CONFIG_FILE, DEFAULTS, sanitize, type Settings } from "./src/config.ts";
import { registerSettingsPage } from "./src/page.ts";
import { registerTools } from "./src/tools.ts";

/** 插件入口：读配置 → 注册渠道 → 启动网关 → 挂页面、工具与服务。 */
export async function apply(ctx: PluginContext): Promise<void> {
  let raw: unknown = DEFAULTS;
  try { raw = await ctx.config.read<Partial<Settings>>(CONFIG_FILE); }
  catch (error: any) { ctx.logger.info("尚未保存过配置，使用默认值", { error: String(error?.message ?? error) }); }

  const bot = new Bot({
    settings: sanitize(raw),
    save: (next) => ctx.config.save(CONFIG_FILE, next),
    channels: ctx.channels as any,
    logger: ctx.logger,
    signal: ctx.signal,
  });

  ctx.effect(() => () => bot.stop());

  ctx.provide("qqbot", {
    apiVersion: "1.0.0",
    status: () => bot.status(),
    sendText: (peer: string, text: string) => bot.sendText(peer, text),
    sendImage: (peer: string, url: string) => bot.sendImage(peer, url),
  });

  registerTools(ctx, bot);
  registerSettingsPage(ctx, bot);
  await bot.start();
  ctx.logger.info("QQ 官方机器人已启动", { account: bot.account });
}
