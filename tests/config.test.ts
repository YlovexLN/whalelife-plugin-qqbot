/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, sanitize } from "../src/config.ts";

test("首次连接默认「询问」权限，主动选「完整」才会放开工具", () => {
  assert.equal(DEFAULTS.permission, "ask");
  assert.equal(sanitize({}).permission, "ask");
  assert.equal(sanitize({ appId: "A", appSecret: "S" }).permission, "ask");
  assert.equal(sanitize({ permission: "full" }).permission, "full");
  assert.equal(sanitize({ permission: "off" }).permission, "off");
  assert.equal(sanitize({ permission: "bogus" }).permission, "ask");
});

test("已保存的权限档位在收敛后保持不变", () => {
  const saved = sanitize({ appId: "A", appSecret: "S", permission: "full", allowUsers: ["U1"] });
  assert.equal(saved.permission, "full");
  assert.deepEqual(saved.allowUsers, ["U1"]);
});
