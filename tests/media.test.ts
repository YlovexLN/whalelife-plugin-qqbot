/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64Media, LOCAL_MEDIA_LIMIT_BYTES, prepareMediaUpload, readLocalMedia, sniffMediaType } from "../src/media.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("魔数识别图片、视频与语音", () => {
  assert.equal(sniffMediaType(PNG), 1);
  assert.equal(sniffMediaType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 1);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("GIF89a...."))), 1);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("RIFF0000WEBP"))), 1);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("BM...."))), 1);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("\0\0\0\x18ftypmp42"))), 2);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("RIFF0000WAVE"))), 3);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("OggS...."))), 3);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("ID3...."))), 3);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("#!AMR...."))), 3);
  assert.equal(sniffMediaType(Uint8Array.from([0x02, ...Buffer.from("#!SILK")])), 3);
  assert.equal(sniffMediaType(Uint8Array.from(Buffer.from("plain text"))), null);
});

test("prepareMediaUpload 支持 URL、本地文件与 base64", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qqbot-media-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const urlUpload = await prepareMediaUpload("https://example.com/a.png");
  assert.deepEqual(urlUpload, { file_type: 1, url: "https://example.com/a.png" });
  const mp4Upload = await prepareMediaUpload({ url: "https://example.com/clip.mp4" });
  assert.deepEqual(mp4Upload, { file_type: 2, url: "https://example.com/clip.mp4" });

  const pngPath = join(root, "pic.png");
  await writeFile(pngPath, PNG);
  const localUpload = await prepareMediaUpload(pngPath);
  assert.equal(localUpload.file_type, 1);
  assert.equal(localUpload.url, undefined);
  assert.equal(localUpload.file_data, Buffer.from(PNG).toString("base64"));
  assert.deepEqual(await prepareMediaUpload({ path: pngPath }), localUpload);

  // 魔数优先于扩展名
  const disguised = join(root, "clip.bin");
  await writeFile(disguised, Uint8Array.from(Buffer.from("\0\0\0\x18ftypmp42")));
  assert.equal((await prepareMediaUpload(disguised)).file_type, 2);

  // 扩展名兜底为文件
  const txtPath = join(root, "note.txt");
  await writeFile(txtPath, "hello");
  const txtUpload = await prepareMediaUpload(txtPath);
  assert.equal(txtUpload.file_type, 4);
  assert.equal(Buffer.from(txtUpload.file_data!, "base64").toString(), "hello");

  const base64 = Buffer.from(PNG).toString("base64");
  const fromBase64 = await prepareMediaUpload({ data: base64, name: "x.png" });
  assert.equal(fromBase64.file_type, 1);
  assert.equal(fromBase64.file_data, base64);
  const fromDataUrl = await prepareMediaUpload("data:image/png;base64," + base64);
  assert.equal(fromDataUrl.file_type, 1);
  assert.equal(fromDataUrl.file_data, base64);
  assert.equal((await prepareMediaUpload({ data: base64, fileType: 4 })).file_type, 4);
});

test("本地文件缺失、目录、空文件与超限都会报错", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qqbot-media-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(() => prepareMediaUpload(join(root, "missing.png")), /本地文件不存在/);
  await assert.rejects(() => prepareMediaUpload(root), /不是普通文件/);
  const empty = join(root, "empty.png");
  await writeFile(empty, new Uint8Array(0));
  await assert.rejects(() => prepareMediaUpload(empty), /本地文件为空/);
  const big = join(root, "big.bin");
  await writeFile(big, new Uint8Array(11));
  await assert.rejects(() => prepareMediaUpload(big, { limit: 10 }), /超过/);
  assert.equal(LOCAL_MEDIA_LIMIT_BYTES, 10 * 1024 * 1024);
  await assert.rejects(() => readLocalMedia(""), /路径为空/);
});

test("base64 校验与上限", () => {
  assert.throws(() => decodeBase64Media(""), /为空/);
  assert.throws(() => decodeBase64Media("not base64!!"), /base64/);
  assert.deepEqual(Array.from(decodeBase64Media(Buffer.from("hi").toString("base64"), 2)), [104, 105]);
  assert.throws(() => decodeBase64Media(Buffer.from("hello").toString("base64"), 4), /超过/);
});
