/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 回复分段：纯函数，不依赖平台、网络与配置存储，便于隔离测试。
 *
 * 切分只做“把一段完整文本拆成有序片段”，不负责发送；保证
 * `segments.join("") === 原文`，不丢字、不重复、不改顺序。
 */

/** 默认句末边界：中英文标点与换行。 */
export const SENTENCE_ENDS = "。！？!?；;…\n\r";

export type SegmentInput = {
  /** 待切分的完整回复。 */
  text: string;
  /** 单段上限（UTF-16 代码单元），同时不超过平台硬上限。 */
  maxChars: number;
  /** 低于该长度的尾段优先并入上一段，避免一句话拆成两条。 */
  minChars?: number;
  /** 额外的分段标点，按字符逐个处理；正则元字符只当普通字符。 */
  delimiters?: string;
  /**
   * 空行（连续两个及以上换行）作为强制边界：段落一定会拆成不同消息，
   * 且不会被 minChars 合并回去。默认开启；显式传 false 时只按容量切分。
   */
  paragraphs?: boolean;
};

export function delimitersOf(extra?: string): Set<string> {
  const set = new Set<string>();
  for (const ch of SENTENCE_ENDS) set.add(ch);
  if (typeof extra === "string") for (const ch of extra) set.add(ch);
  return set;
}

/** 把文本切成“句子”片段：边界字符留在前一片段末尾，空白不吞掉。 */
export function tokenize(text: string, delimiters: Set<string>): string[] {
  const tokens: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (!delimiters.has(text[index])) continue;
    let end = index + 1;
    while (end < text.length && delimiters.has(text[end])) end += 1;
    tokens.push(text.slice(start, end));
    start = end;
    index = end - 1;
  }
  if (start < text.length) tokens.push(text.slice(start));
  return tokens.filter((token) => token.length > 0);
}

/** 长度兜底：优先在换行或空格处断开，避免切开代理对（emoji 等）。 */
export function hardSplit(text: string, limit: number): string[] {
  const size = Math.max(1, Math.floor(limit));
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const floor = Math.floor(size * 0.5);
    let cut = rest.lastIndexOf("\n", size - 1);
    if (cut < floor) cut = rest.lastIndexOf(" ", size - 1);
    if (cut < floor) cut = size;
    if (cut <= 0) cut = size;
    if (cut < rest.length) {
      const before = rest.charCodeAt(cut - 1);
      const after = rest.charCodeAt(cut);
      const pair = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
      if (pair && cut + 1 < rest.length) cut += 1;
    }
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/**
 * 该 token 是否以段落边界结尾：尾部连续的边界字符里含两个及以上换行。
 * `\r\n\r\n` 这类 Windows 换行同样按一段空行处理。
 */
function endsParagraph(token: string, delimiters: Set<string>): boolean {
  let newlines = 0;
  for (let index = token.length - 1; index >= 0 && delimiters.has(token[index]); index -= 1) {
    if (token[index] === "\n") newlines += 1;
  }
  return newlines >= 2;
}

/** 空白段合并到相邻段；过短的尾段并入上一段（不超上限时）。 */
function tidy(
  segments: string[],
  minChars: number,
  limit: number,
  /** 该下标处是否为新段落起点：是则不做跨段落的尾段合并。 */
  startsParagraph?: (index: number) => boolean,
): string[] {
  const out = segments.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = 0; index < out.length; index += 1) {
      if (!out[index] || out[index].trim()) continue;
      if (out.length === 1) return [out[0]];
      if (index > 0) out[index - 1] += out[index];
      else out[1] = out[0] + out[1];
      out.splice(index, 1);
      changed = true;
      break;
    }
  }
  while (out.length > 1) {
    const last = out[out.length - 1];
    const prev = out[out.length - 2];
    // 段落边界是硬边界：合并回去就等于没分段。
    if (startsParagraph?.(out.length - 1)) break;
    if (last.length >= minChars || prev.length + last.length > limit) break;
    out.splice(out.length - 2, 2, prev + last);
  }
  return out;
}

/** 把一段完整回复拆成有序片段；空文本返回空数组。 */
export function segmentText(input: SegmentInput): string[] {
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) return [];
  const limit = Math.max(1, Math.floor(input.maxChars));
  const minChars = Math.min(limit, Math.max(1, Math.floor(input.minChars ?? Math.min(40, limit))));
  const delimiters = delimitersOf(input.delimiters);
  const paragraphs = input.paragraphs !== false;
  const tokens = tokenize(text, delimiters);
  const segments: string[] = [];
  let current = "";
  // 纯空白不单独成段：留作下一段前缀，避免出现空白消息或撑破单段上限。
  const flush = () => { if (current && current.trim()) { segments.push(current); current = ""; } };
  for (const token of tokens) {
    if (token.length > limit) {
      flush();
      const pieces = hardSplit(token, limit);
      for (let index = 0; index < pieces.length - 1; index += 1) segments.push(pieces[index]);
      current = pieces[pieces.length - 1] ?? "";
    } else {
      if (current && current.length + token.length > limit) flush();
      current += token;
    }
    // 空行是硬边界：即使总长没到上限，也在这里切开。
    if (paragraphs && endsParagraph(token, delimiters)) flush();
  }
  flush();
  if (current) {
    if (segments.length) segments[segments.length - 1] += current;
    else segments.push(current);
    current = "";
  }
  const startsParagraph = paragraphs
    ? (index: number) => index > 0 && index < segments.length && endsParagraph(segments[index - 1], delimiters)
    : undefined;
  return tidy(segments, minChars, limit, startsParagraph);
}
