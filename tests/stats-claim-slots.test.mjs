/**
 * 回归测试：后台 stats 统计时，自助领码的限流槽位（无 code 字段）
 * 不应被误算成兑换码，否则「总数/已用完」会虚高。
 * 核心逻辑与 netlify/functions/admin-codes.mjs 的 stats 分支保持一致。
 */
import test from "node:test";
import assert from "node:assert/strict";

function makeStore() {
  const data = new Map([
    ["ICE-AAAA1111", { code: "ICE-AAAA1111", used: 0, maxUses: 1, enabled: true }],
    ["ICE-BBBB2222", { code: "ICE-BBBB2222", used: 1, maxUses: 1, enabled: true }],
    // 自助领码产生的限流槽位：只有 count/day，没有 code 字段
    ["claim:2026-12-02:abc123", { count: 2, day: "2026-12-02" }],
    ["claim:2026-12-02:def456", { count: 1, day: "2026-12-02" }],
  ]);
  return {
    async list() { return { blobs: [...data.keys()].map(key => ({ key })) }; },
    async get(key, opts) {
      const item = data.get(key);
      if (!item) return null;
      return opts?.type === "json" ? { ...item } : JSON.stringify(item);
    },
  };
}

// 与线上函数一致的 stats 核心逻辑（含本次修复：过滤无 code 记录）
async function statsLogic(store) {
  const { blobs } = await store.list();
  let total = 0, active = 0, exhausted = 0, disabled = 0, uses = 0;
  await Promise.all(
    blobs.map(async (b) => {
      let r;
      try {
        const rec = await store.get(b.key, { type: "json" });
        r = typeof rec === "string" ? JSON.parse(rec) : rec;
      } catch { return; }
      if (!r || typeof r !== "object" || !r.code) return;
      total++; uses += Number(r.used) || 0;
      if (r.enabled === false) disabled++;
      else if ((Number(r.used) || 0) >= (Number(r.maxUses) || 0)) exhausted++;
      else active++;
    })
  );
  return { total, active, exhausted, disabled, uses };
}

test("stats 忽略自助领码限流槽位，统计不虚高", async () => {
  const s = await statsLogic(makeStore());
  assert.equal(s.total, 2, "总数应为 2 个真实兑换码，不含 2 个限流槽位");
  assert.equal(s.active, 1);
  assert.equal(s.exhausted, 1);
  assert.equal(s.uses, 1);
});
