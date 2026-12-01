/**
 * 批量删除逻辑测试：验证勾选删除、前缀删除、防呆限制。
 * 核心逻辑与 netlify/functions/admin-codes.mjs 的 batchDelete 分支保持一致。
 */
import test from "node:test";
import assert from "node:assert/strict";

function normalizeCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

function makeStore(keys) {
  const deleted = [];
  const all = new Set(keys);
  return {
    deleted,
    async list() { return { blobs: [...all].map(key => ({ key })) }; },
    async delete(key) { all.delete(key); deleted.push(key); },
  };
}

// 与线上函数一致的 batchDelete 核心逻辑
async function batchDeleteLogic(store, body) {
  const rawCodes = Array.isArray(body.codes) ? body.codes : [];
  const rawPrefix = normalizeCode(body.prefix || "");
  if (!rawCodes.length && !rawPrefix) return { ok: false, reason: "请先勾选兑换码或填写前缀" };
  if (rawPrefix && rawPrefix.length < 2) return { ok: false, reason: "前缀至少需要 2 个字符" };
  const targets = new Set(rawCodes.map(normalizeCode).filter(Boolean));
  if (rawPrefix) {
    const { blobs } = await store.list();
    for (const b of blobs) {
      if (normalizeCode(b.key).startsWith(rawPrefix)) targets.add(b.key);
    }
  }
  if (!targets.size) return { ok: false, reason: "没有找到匹配的兑换码" };
  if (targets.size > 500) return { ok: false, reason: "单次最多删除 500 个" };
  let deleted = 0;
  for (const code of targets) {
    try { await store.delete(code); deleted++; } catch { /* skip */ }
  }
  return { ok: true, deleted };
}

const KEYS = [
  "ICE-AAAA1111", "ICE-BBBB2222", "ICE-CCCC3333",
  "VIP-XXXX9999", "VIP-YYYY8888",
];

test("按勾选删除：只删除指定码，其他保留", async () => {
  const store = makeStore(KEYS);
  const r = await batchDeleteLogic(store, { codes: ["ice-aaaa1111", "ICE-CCCC3333"] });
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 2);
  assert.deepEqual(store.deleted.sort(), ["ICE-AAAA1111", "ICE-CCCC3333"]);
});

test("按前缀删除：删除所有匹配前缀的码", async () => {
  const store = makeStore(KEYS);
  const r = await batchDeleteLogic(store, { prefix: "ice" });
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 3);
  assert.deepEqual(store.deleted.sort(), ["ICE-AAAA1111", "ICE-BBBB2222", "ICE-CCCC3333"]);
});

test("勾选 + 前缀并用：去重后只删一次", async () => {
  const store = makeStore(KEYS);
  const r = await batchDeleteLogic(store, { codes: ["ICE-AAAA1111"], prefix: "ICE" });
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 3);
  assert.equal(store.deleted.length, 3);
});

test("防呆：空参数 / 前缀过短 / 无匹配 / 超 500 均拒绝", async () => {
  assert.equal((await batchDeleteLogic(makeStore(KEYS), {})).ok, false);
  assert.equal((await batchDeleteLogic(makeStore(KEYS), { prefix: "I" })).ok, false);
  assert.equal((await batchDeleteLogic(makeStore(KEYS), { prefix: "NOPE" })).ok, false);
  const many = Array.from({ length: 501 }, (_, i) => "X-" + i);
  assert.equal((await batchDeleteLogic(makeStore(many), { codes: many })).ok, false);
});
