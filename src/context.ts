/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 只声明本插件真正用到的宿主公开契约（结构化类型），不引用主干内部模块。 */

export type Logger = {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
};

export type PageHandler = (req: any, res: any, context: { signal: AbortSignal }) => unknown;

export type PluginContext = {
  apiVersion: string;
  logger: Logger;
  signal: AbortSignal;
  config: {
    read<T = Record<string, unknown>>(file?: string): Promise<T>;
    save<T>(file: string, value: T): Promise<void>;
  };
  channels: {
    register(adapter: any): { dispose(): void; receive(message: any, options?: { signal?: AbortSignal }): Promise<unknown> };
    readonly supportsActivePersona?: true;
  };
  web: {
    page(path: string, handler: PageHandler, entry?: { title: string; settings?: boolean; navigation?: boolean }): () => void;
    api(path: string, handler: PageHandler): () => void;
  };
  tools: {
    register(tool: { name: string; description: string; schema: Record<string, unknown>; danger?: "safe" | "ask" | "full"; run(args: any, session?: any): unknown }): () => void;
  };
  provide(name: string, value: unknown): void;
  effect<T>(fn: () => T): T;
};
