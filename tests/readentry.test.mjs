/**
 * 关键回归测试：直接调用真实 _lib.mjs 的 readEntry，
 * 确保它按 @netlify/blobs 的真实返回结构 { data, etag, metadata } 读取。
 * 曾因误读 entry.value 导致 verify-code 永远返回「兑换码不存在」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readEntry } from "../netlify/functions/_lib.mjs";

// 模拟真实 SDK：getWithMetadata 返回 { data, etag, metadata }
function realShapedStore(record) {
  return {
    async getWithMetadata(key, opts) {
      if (!record || key !== record.code) return null;
      return {
        data: opts?.type === "json" ? { ...record } : JSON.stringify(record),
        etag: '"real-etag-123"',
        metadata: {},
      };
    },
  };
}

test("readEntry 能从真实结构 { data, etag } 中读出记录", async () => {
  const rec = { code: "ICE-TEST1234", maxUses: 1, used: 0, enabled: true, createdAt: "2026-12-02T00:00:00.000Z" };
  const entry = await readEntry(realShapedStore(rec), rec.code);
  assert.ok(entry, "readEntry 不应返回 null");
  assert.equal(entry.data.code, rec.code);
  assert.equal(entry.data.maxUses, 1);
  assert.equal(entry.etag, '"real-etag-123"');
});

test("readEntry 对不存在的码返回 null", async () => {
  const entry = await readEntry(realShapedStore(null), "ICE-NOPE");
  assert.equal(entry, null);
});
