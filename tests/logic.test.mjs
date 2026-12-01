/**
 * 纯逻辑单元测试：用一个内存版 Blobs 模拟后端函数的计次行为，
 * 校验「扣次数 / 次数用尽 / 停用 / 不存在 / 并发乐观锁」等关键分支。
 * 不依赖网络与真实 Netlify 环境。
 */
import test from "node:test";
import assert from "node:assert/strict";

// ---- 内存版 store（模拟 @netlify/blobs 的 getWithMetadata / set / list / delete） ----
function makeStore() {
  const data = new Map(); // key -> { value: object, etag: string }
  let rev = 0;
  const nextEtag = () => `"e${++rev}"`;
  return {
    async getWithMetadata(key, opts) {
      const item = data.get(key);
      if (!item) return null;
      // 与真实 @netlify/blobs 一致：字段是 data（不是 value）
      return {
        data: opts?.type === "json" ? { ...item.value } : JSON.stringify(item.value),
        etag: item.etag,
        metadata: {},
      };
    },
    async get(key, opts) {
      const item = data.get(key);
      if (!item) return null;
      return opts?.type === "json" ? { ...item.value } : JSON.stringify(item.value);
    },
    async list() {
      return { blobs: [...data.keys()].map((key) => ({ key, etag: data.get(key).etag })) };
    },
    async set(key, value, opts) {
      const existing = data.get(key);
      if (opts?.onlyIfNew && existing) return { modified: false };
      if (opts?.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false };
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      data.set(key, { value: parsed, etag: nextEtag() });
      return { modified: true, etag: data.get(key).etag };
    },
    async delete(key) { data.delete(key); },
    _data: data,
  };
}

// ---- 复刻 verify-code 的核心扣减逻辑（与线上函数一致） ----
async function verify(store, code) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = await store.getWithMetadata(code, { type: "json", consistency: "strong" });
    if (!entry) return { ok: false, reason: "兑换码不存在" };
    const rec = entry.data;
    if (rec.enabled === false) return { ok: false, reason: "已停用" };
    const maxUses = Number(rec.maxUses) || 0;
    const used = Number(rec.used) || 0;
    if (used >= maxUses) return { ok: false, reason: "次数已用完", remaining: 0 };
    const updated = { ...rec, used: used + 1 };
    let result;
    try { result = await store.set(code, JSON.stringify(updated), { onlyIfMatch: entry.etag || undefined }); }
    catch { result = { modified: false }; }
    if (result && result.modified !== false) {
      return { ok: true, remaining: Math.max(0, maxUses - used - 1), used: used + 1 };
    }
  }
  return { ok: false, reason: "繁忙" };
}

function seed(store, code, maxUses, used = 0, enabled = true) {
  store._data.set(code, {
    value: { code, maxUses, used, enabled, createdAt: "2026-01-01T00:00:00.000Z", note: "" },
    etag: '"seed"',
  });
}

test("不存在的兑换码被拒绝", async () => {
  const store = makeStore();
  const r = await verify(store, "ICE-NOTFOUND");
  assert.equal(r.ok, false);
  assert.match(r.reason, /不存在/);
});

test("每次验证扣 1 次，返回正确剩余次数", async () => {
  const store = makeStore();
  seed(store, "ICE-AAAA1111", 3);
  assert.deepEqual(await verify(store, "ICE-AAAA1111"), { ok: true, remaining: 2, used: 1 });
  assert.deepEqual(await verify(store, "ICE-AAAA1111"), { ok: true, remaining: 1, used: 2 });
  assert.deepEqual(await verify(store, "ICE-AAAA1111"), { ok: true, remaining: 0, used: 3 });
});

test("次数用尽后被拒绝，且不再扣减", async () => {
  const store = makeStore();
  seed(store, "ICE-BBBB2222", 1, 1);
  const r = await verify(store, "ICE-BBBB2222");
  assert.equal(r.ok, false);
  assert.match(r.reason, /用完/);
  assert.equal(store._data.get("ICE-BBBB2222").value.used, 1); // 未变
});

test("已停用的兑换码被拒绝", async () => {
  const store = makeStore();
  seed(store, "ICE-CCCC3333", 5, 0, false);
  const r = await verify(store, "ICE-CCCC3333");
  assert.equal(r.ok, false);
  assert.match(r.reason, /停用/);
});

test("乐观锁：并发扣减不会超发", async () => {
  const store = makeStore();
  seed(store, "ICE-DDDD4444", 3);
  const results = await Promise.all([verify(store, "ICE-DDDD4444"), verify(store, "ICE-DDDD4444"), verify(store, "ICE-DDDD4444")]);
  assert.equal(results.filter((r) => r.ok).length, 3); // 3 次都成功
  assert.equal(store._data.get("ICE-DDDD4444").value.used, 3); // 恰好扣 3 次，不多不少
});

test("并发超过上限时，多余请求被拒绝", async () => {
  const store = makeStore();
  seed(store, "ICE-EEEE5555", 2);
  const results = await Promise.all(Array.from({ length: 5 }, () => verify(store, "ICE-EEEE5555")));
  assert.equal(results.filter((r) => r.ok).length, 2); // 只有 2 次成功
  assert.equal(store._data.get("ICE-EEEE5555").value.used, 2); // 不会超发
});

test("list 能列出全部码，delete 能删除", async () => {
  const store = makeStore();
  seed(store, "ICE-FFFF6666", 1);
  seed(store, "ICE-GGGG7777", 2);
  assert.equal((await store.list()).blobs.length, 2);
  await store.delete("ICE-FFFF6666");
  assert.equal((await store.list()).blobs.length, 1);
});
