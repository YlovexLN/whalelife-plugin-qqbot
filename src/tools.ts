/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { PluginContext } from "./context.ts";
import type { MediaSource } from "./media.ts";

type BotLike = {
  status(): any;
  sendText(peer: string, text: string, options?: { segment?: boolean }): Promise<void>;
  sendImage(peer: string, source: string | MediaSource): Promise<void>;
};

const PEER_HELP = "peer 形如 c2c:<用户openid> 或 group:<群openid>[:<成员openid>]，可从会话或 /qqbot 日志里取得";

/** 工具失败必须回成文本：宿主把注册工具抛出的异常当作插件故障，整插件会被判 failed 并断开连接。 */
function failureText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return "发送失败：" + (message.trim() || "未知错误");
}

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
      try {
        // 工具是显式的一次性发送：不分段，避免模型以为只发了一条却刷出多条消息。
        await bot.sendText(peer, text, { segment: false });
      } catch (error) { return failureText(error); }
      return "已发送";
    },
  });

  ctx.tools.register({
    name: "qqbot_send_image",
    description: "通过 QQ 官方机器人发送图片、视频、语音或文件。支持公网 URL、服务器本地文件路径，或 base64 文件内容（file_data）。" + PEER_HELP + "。",
    schema: {
      peer: { type: "string", description: "目标会话，例如 c2c:ABC123 或 group:GROUP1" },
      url: { type: "string", description: "公网可访问的 http(s) 地址；与 path、file_data 三选一" },
      path: { type: "string", description: "服务器上的本地文件路径；与 url、file_data 三选一" },
      file_data: { type: "string", description: "base64 编码的文件内容（可带 data URL 前缀）；与 url、path 三选一" },
      file_name: { type: "string", description: "可选文件名，用于推断文件类型（如 a.png、b.mp4）" },
      file_type: { type: "number", description: "可选文件类型：1 图片 2 视频 3 语音 4 文件；不填按内容与扩展名推断" },
    },
    danger: "ask",
    async run(args: any) {
      const peer = String(args?.peer ?? "").trim();
      const url = String(args?.url ?? "").trim();
      const path = String(args?.path ?? "").trim();
      const fileData = String(args?.file_data ?? "").trim();
      if (!peer) return "缺少 peer";
      const chosen = [url, path, fileData].filter(Boolean).length;
      if (chosen === 0) return "缺少 url、path 或 file_data（三选一）";
      if (chosen > 1) return "url、path、file_data 只能填一个";
      if (url && !/^https?:\/\//i.test(url)) return "url 只支持 http(s) 地址";
      const name = typeof args?.file_name === "string" ? args.file_name.trim() : "";
      const fileType = typeof args?.file_type === "number" && Number.isInteger(args.file_type) && args.file_type >= 1 && args.file_type <= 4
        ? args.file_type : undefined;
      const explicit: { fileType?: number } = fileType === undefined ? {} : { fileType };
      try {
        if (url) await bot.sendImage(peer, { url, ...(name ? { name } : {}), ...explicit });
        else if (path) await bot.sendImage(peer, { path, ...explicit });
        else await bot.sendImage(peer, { data: fileData, ...(name ? { name } : {}), ...explicit });
      } catch (error) { return failureText(error); }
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
