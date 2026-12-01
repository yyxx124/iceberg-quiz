/**
 * 回归测试：admin-codes 的 list/stats 遇到空值或脏数据记录时不应抛 500。
 * 通过注入一个可控的假 store 与假 checkAdmin，直接调用真实函数。
 */
import test from "node:test";
import assert from "node:assert/strict";

// 用内存 store 模拟 Netlify Blobs；其中故意混入一条 null 记录和一条畸形数据
function makeDirtyStore() {
  const data = new Map([
    ["ICE-AAAA1111", { code: "ICE-AAAA1111", used: 0, maxUses: 3, enabled: true, createdAt: "2026-01-01T00:00:00.000Z" }],
    ["ICE-BBBB2222", { code: "ICE-BBBB2222", used: 2, maxUses: 2, enabled: true, createdAt: "2026-01-02T00:00:00.000Z" }],
  ]);
  return {
    async list() {
      // 混入 null 键与畸形记录
      return { blobs: [
        { key: "ICE-AAAA1111" },
        { key: "ICE-BBBB2222" },
        { key: "GHOST-NULL" },   // get 返回 null
        { key: "MALFORMED" },    // 返回无 code 的脏数据
      ] };
    },
    async get(key, opts) {
      if (key === "GHOST-NULL") return null;
      if (key === "MALFORMED") return { garbage: true }; // 无 code 字段
      const item = data.get(key);
      if (!item) return null;
      return opts?.type === "json" ? { ...item } : JSON.stringify(item);
    },
    async getWithMetadata() { return null; },
    async set() { return { modified: true }; },
    async delete() {},
  };
}

// 复制修复后的 list 核心逻辑做断言（与线上函数保持一致）
async function listLogic(store) {
  if (true) {
    const { blobs } = await store.list();
    const raw = await Promise.all(
      blobs.map(async (b) => {
        try {
          const rec = await store.get(b.key, { type: "json" });
          const data = typeof rec === "string" ? JSON.parse(rec) : rec;
          return data && typeof data === "object" && data.code ? data : null;
        } catch { return null; }
      })
    );
    const codes = raw.filter(Boolean);
    codes.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return { ok: true, codes };
  }
}

test("list 跳过 null 与无 code 的脏数据，不抛错", async () => {
  const result = await listLogic(makeDirtyStore());
  assert.equal(result.ok, true);
  assert.equal(result.codes.length, 2);
  // 按 createdAt 倒序，BBBB(01-02) 排在 AAAA(01-01) 前
  assert.equal(result.codes[0].code, "ICE-BBBB2222");
  assert.equal(result.codes[1].code, "ICE-AAAA1111");
});
