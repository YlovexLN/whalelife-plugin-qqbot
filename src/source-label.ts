/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 主干注入到回复正文里的来源标注：只给模型当资料，不应该出现在发往 QQ 的正文里。 */

/** 整行只有一条【历史来源 …】标注、没有其它正文。 */
const MARKER_LINE = /^[ \t]*【历史来源 [^】\r\n]*】[ \t\r]*$/u;
/** 标注和正文挤在同一行时，只削掉开头这一条。 */
const LEADING_MARKER = /^[ \t]*【历史来源 [^】\r\n]*】[ \t]*/u;

/**
 * 去掉模型复述出来的【历史来源 …】标注行。
 * 只处理这一种格式：其余正文原样返回，只有标注时返回空串。
 */
export function stripSourceLabels(text: string): string {
  if (typeof text !== "string" || !text.includes("【历史来源 ")) return text;
  const kept = text.split("\n").filter((line) => !MARKER_LINE.test(line)).join("\n");
  return kept.replace(LEADING_MARKER, "");
}
