/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 插件配置：只描述能通过控制台页面调整的字段，密钥永不出现在页面回显里。 */

export type Permission = "off" | "ask" | "full";
export type GroupSession = "member" | "group";

export type Settings = {
  /** 关闭后不建立网关连接，但仍保留页面与工具。 */
  enabled: boolean;
  appId: string;
  appSecret: string;
  /**
   * 直接回传给主干的权限档位，与渠道注册的 permission 一致。
   * 默认「询问」：首次连接只填凭证时，陌生人发来的消息不会直接进入工具调用。
   */
  permission: Permission;
  /** 订阅单聊（C2C_MESSAGE_CREATE）。 */
  direct: boolean;
  /** 订阅群内 @ 机器人（GROUP_AT_MESSAGE_CREATE）。 */
  group: boolean;
  /** 群聊会话归属：每个成员独立会话，还是整群共用一个会话。 */
  groupSession: GroupSession;
  /** 被动回复窗口过期或次数用尽后，是否改发主动消息。 */
  allowActiveMessage: boolean;
  /** 机器人还在回复时收到的补充，是否并进当前轮（插话），而不是排队到下一轮。 */
  interject: boolean;
  /**
   * 插话开启时，没有在途轮的情况下先等这么多毫秒再开一轮：
   * 窗口内连续发来的几条会合并成同一轮，避免「刚发完又补一句」变成两次回复。
   * 0 表示立即开轮。
   */
  interjectWindowMs: number;
  /** 单条发出的最大字符数（平台硬上限），超长按段落切分发送。 */
  maxChars: number;
  /** 是否把一条完整回复拆成多条消息依次发送；关闭时保持单条行为。 */
  segmentEnabled: boolean;
  /** 分段适用的场景。 */
  segmentDirect: boolean;
  segmentGroup: boolean;
  /** 单段最大字符数；不超过 maxChars。 */
  segmentMaxChars: number;
  /** 尾段短于该长度时并入上一段。 */
  segmentMinChars: number;
  /** 额外的分段标点，按字符处理，正则元字符只当普通字符。 */
  segmentDelimiters: string;
  /** 空行（连续两个换行）强制分段：一段回复里的多段文字会拆成多条消息。 */
  segmentParagraphs: boolean;
  /** 相邻两段之间的等待毫秒数。 */
  segmentIntervalMs: number;
  /** 单次回复最多拆成几条；超过则整条不发，避免刷屏与越界。 */
  segmentMaxParts: number;
  /** 逐段投递账本保留条数（未完成的总是保留）。 */
  deliveryRetention: number;
  /** 白名单：为空表示不限制。 */
  allowUsers: string[];
  allowGroups: string[];
  reconnectMaxMs: number;
  requestTimeoutMs: number;
  /** 休眠兼容模式：默认关闭（完整功能，常驻）；开启后只保留发送工具与只读页面，供宿主空闲释放进程。 */
  hibernationCompatible: boolean;
};

export const CONFIG_FILE = "config.json";

export const DEFAULTS: Settings = {
  enabled: true,
  appId: "",
  appSecret: "",
  permission: "ask",
  direct: true,
  group: true,
  groupSession: "member",
  allowActiveMessage: false,
  interject: false,
  interjectWindowMs: 350,
  maxChars: 1800,
  segmentEnabled: false,
  segmentDirect: true,
  segmentGroup: true,
  segmentMaxChars: 300,
  segmentMinChars: 40,
  segmentDelimiters: "",
  segmentParagraphs: true,
  segmentIntervalMs: 400,
  segmentMaxParts: 8,
  deliveryRetention: 100,
  allowUsers: [],
  allowGroups: [],
  reconnectMaxMs: 60000,
  requestTimeoutMs: 15000,
  hibernationCompatible: false,
};

function text(value: unknown, fallback: string, max = 200): string {
  return typeof value === "string" ? value.slice(0, max) : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function whole(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed && trimmed.length <= 200) seen.add(trimmed);
    if (seen.size >= 200) break;
  }
  return [...seen];
}

/** 把任意来源的对象收敛成合法配置；未知字段丢弃，非法值回退默认。 */
export function sanitize(raw: unknown): Settings {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const permission = source.permission;
  const groupSession = source.groupSession;
  return {
    enabled: flag(source.enabled, DEFAULTS.enabled),
    appId: text(source.appId, DEFAULTS.appId, 64).trim(),
    appSecret: text(source.appSecret, DEFAULTS.appSecret, 200).trim(),
    permission: permission === "off" || permission === "ask" || permission === "full" ? permission : DEFAULTS.permission,
    direct: flag(source.direct, DEFAULTS.direct),
    group: flag(source.group, DEFAULTS.group),
    groupSession: groupSession === "group" ? "group" : "member",
    allowActiveMessage: flag(source.allowActiveMessage, DEFAULTS.allowActiveMessage),
    interject: flag(source.interject, DEFAULTS.interject),
    interjectWindowMs: whole(source.interjectWindowMs, DEFAULTS.interjectWindowMs, 0, 3000),
    maxChars: whole(source.maxChars, DEFAULTS.maxChars, 100, 5000),
    segmentEnabled: flag(source.segmentEnabled, DEFAULTS.segmentEnabled),
    segmentDirect: flag(source.segmentDirect, DEFAULTS.segmentDirect),
    segmentGroup: flag(source.segmentGroup, DEFAULTS.segmentGroup),
    segmentMaxChars: whole(source.segmentMaxChars, DEFAULTS.segmentMaxChars, 50, 5000),
    segmentMinChars: whole(source.segmentMinChars, DEFAULTS.segmentMinChars, 20, 1000),
    segmentDelimiters: text(source.segmentDelimiters, DEFAULTS.segmentDelimiters, 40).trim(),
    segmentParagraphs: flag(source.segmentParagraphs, DEFAULTS.segmentParagraphs),
    segmentIntervalMs: whole(source.segmentIntervalMs, DEFAULTS.segmentIntervalMs, 0, 10000),
    segmentMaxParts: whole(source.segmentMaxParts, DEFAULTS.segmentMaxParts, 1, 64),
    deliveryRetention: whole(source.deliveryRetention, DEFAULTS.deliveryRetention, 10, 1000),
    allowUsers: textList(source.allowUsers),
    allowGroups: textList(source.allowGroups),
    reconnectMaxMs: whole(source.reconnectMaxMs, DEFAULTS.reconnectMaxMs, 1000, 600000),
    requestTimeoutMs: whole(source.requestTimeoutMs, DEFAULTS.requestTimeoutMs, 2000, 60000),
    hibernationCompatible: flag(source.hibernationCompatible, DEFAULTS.hibernationCompatible),
  };
}

/** 页面展示用：密钥只给出是否已保存，绝不回显内容。 */
export function redacted(settings: Settings): Settings & { hasSecret: boolean } {
  return { ...settings, appSecret: "", hasSecret: Boolean(settings.appSecret) };
}

export function credentials(settings: Settings): { ok: boolean; reason?: string } {
  if (!settings.appId.trim()) return { ok: false, reason: "尚未填写 AppID" };
  if (!settings.appSecret.trim()) return { ok: false, reason: "尚未填写 AppSecret" };
  return { ok: true };
}
