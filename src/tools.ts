/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./context.ts";

type BotLike = {
  status(): any;
  sendText(peer: string, text: string, options?: { segment?: boolean }): Promise<void>;
  sendImage(peer: string, url: string): Promise<void>;
};

const PEER_HELP = "peer 形如 c2c:<用户openid> 或 group:<群openid>[:<成员openid>]，可从会话或 /qqbot 日志里取得";

export function registerTools(ctx: PluginContext, bot: BotLike): void {
  ctx.tools.register({
    name: "qqbot_send",
    description: "通过 QQ 官方机器人向指定会话发送文本消息。" + PEER_HELP + "。",
    schema: {
      peer: { type: "string", description: "目标会话，例如 c2c:ABC123 或 group:GROUP1:USER1" },
      text: { type: "string", description: "要发送的文本" },
    },
    danger: "ask",
    async run(args: any) {
      const peer = String(args?.peer ?? "").trim();
      const text = String(args?.text ?? "");
      if (!peer) return "缺少 peer";
      if (!text.trim()) return "缺少 text";
      // 工具是显式的一次性发送：不分段，避免模型以为只发了一条却刷出多条消息。
      await bot.sendText(peer, text, { segment: false });
      return "已发送";
    },
  });

  ctx.tools.register({
    name: "qqbot_send_image",
    description: "通过 QQ 官方机器人发送一张公网可访问的图片或文件（平台按 URL 转存）。",
    schema: {
      peer: { type: "string", description: "目标会话，例如 c2c:ABC123 或 group:GROUP1" },
      url: { type: "string", description: "公网可访问的 https 地址" },
    },
    danger: "ask",
    async run(args: any) {
      const peer = String(args?.peer ?? "").trim();
      const url = String(args?.url ?? "").trim();
      if (!peer || !url) return "缺少 peer 或 url";
      if (!/^https?:\/\//i.test(url)) return "只支持 http(s) 地址";
      await bot.sendImage(peer, url);
      return "已发送";
    },
  });

  ctx.tools.register({
    name: "qqbot_status",
    description: "查看 QQ 官方机器人的网关连接状态、最近事件与收发计数。",
    schema: {},
    danger: "safe",
    async run() {
      return bot.status();
    },
  });
}
