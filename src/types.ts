/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** 与主干渠道契约一致的图片入参（PNG/JPEG/WebP，单张 ≤4 MiB）。 */
export type ChannelImage = {
  type: "image";
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: Uint8Array;
  detail?: "auto" | "low" | "high";
};
