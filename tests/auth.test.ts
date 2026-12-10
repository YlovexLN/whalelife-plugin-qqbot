/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { TokenSource, AuthError } from "../src/auth.ts";
import { Api, ApiError } from "../src/api.ts";
import { jsonFetch } from "./helpers.ts";

test("access_token 在有效期内复用，不会重复请求", async () => {
  let now = 0;
  const { fetch, calls } = jsonFetch(() => ({ body: { access_token: "T1", expires_in: "7200" } }));
  const tokens = new TokenSource({ appId: "1", appSecret: "s", fetch, now: () => now });
  assert.equal(await tokens.get(), "T1");
  assert.equal(await tokens.get(), "T1");
  assert.equal(calls.length, 1);
});

test("临近过期 60 秒内换新凭证", async () => {
  let now = 0;
  let counter = 0;
  const { fetch } = jsonFetch(() => ({ body: { access_token: "T" + (++counter), expires_in: "7200" } }));
  const tokens = new TokenSource({ appId: "1", appSecret: "s", fetch, now: () => now });
  assert.equal(await tokens.get(), "T1");
  now = 7200_000 - 61_000;
  assert.equal(await tokens.get(), "T1");
  now = 7200_000 - 59_000;
  assert.equal(await tokens.get(), "T2");
});

test("并发取凭证只发一次请求", async () => {
  const { fetch, calls } = jsonFetch(() => ({ body: { access_token: "T1", expires_in: "7200" } }));
  const tokens = new TokenSource({ appId: "1", appSecret: "s", fetch });
  const values = await Promise.all([tokens.get(), tokens.get(), tokens.get()]);
  assert.deepEqual(values, ["T1", "T1", "T1"]);
  assert.equal(calls.length, 1);
});

test("业务错误码即使 HTTP 200 也抛出 AuthError", async () => {
  const { fetch } = jsonFetch(() => ({ status: 200, body: { code: 100016, message: "invalid appid or secret" } }));
  const tokens = new TokenSource({ appId: "1", appSecret: "bad", fetch });
  await assert.rejects(() => tokens.get(), (error: unknown) => error instanceof AuthError && error.code === 100016);
});

test("密钥变更后丢弃缓存并重新登录", async () => {
  let counter = 0;
  const { fetch, calls } = jsonFetch(() => ({ body: { access_token: "T" + (++counter), expires_in: "7200" } }));
  const tokens = new TokenSource({ appId: "1", appSecret: "a", fetch });
  assert.equal(await tokens.get(), "T1");
  tokens.update("1", "b");
  assert.equal(await tokens.get(), "T2");
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].init.body).clientSecret, "b");
});

test("接口 401 时强制刷新并只重试一次", async () => {
  let issued = 0;
  let posts = 0;
  const { fetch } = jsonFetch((url) => {
    if (url.endsWith("/app/getAppAccessToken")) return { body: { access_token: "T" + (++issued), expires_in: "7200" } };
    posts += 1;
    if (posts === 1) return { status: 401, body: { message: "unauthorized" } };
    return { body: { id: "MSG", timestamp: "now" } };
  });
  const tokens = new TokenSource({ appId: "1", appSecret: "s", fetch });
  const api = new Api({ tokens, fetch });
  const result = await api.sendDirectMessage("U1", { msg_type: 0, content: "hi" });
  assert.equal(result.id, "MSG");
  assert.equal(issued, 2);
});

test("发消息接口把业务错误码转成 ApiError", async () => {
  const { fetch } = jsonFetch((url) => url.endsWith("/getAppAccessToken")
    ? { body: { access_token: "T", expires_in: "7200" } }
    : { body: { code: 40034, message: "msg_id 过期" } });
  const tokens = new TokenSource({ appId: "1", appSecret: "s", fetch });
  const api = new Api({ tokens, fetch });
  await assert.rejects(() => api.sendGroupMessage("G1", { msg_type: 0, content: "hi" }),
    (error: unknown) => error instanceof ApiError && error.code === 40034);
});
