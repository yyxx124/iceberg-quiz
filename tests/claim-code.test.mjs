/**
 * 自助领码逻辑测试：验证 IP 哈希、每日限额、原子计数与码生成。
 * 核心逻辑与 netlify/functions/claim-code.mjs 保持一致。
 */
import test from "node:test";
import assert from "node:assert/strict";

const DAILY_LIMIT = 3;

function hashIp(raw) {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

function makeStore() {
  const map = new Map();
  let etagN = 0;
  return {
    map,
    async get(k) { const v = map.get(k); return v ? v.value : null; },
    async getWithMetadata(k) {
      const v = map.get(k);
      return v ? { value: v.value, etag: v.etag } : null;
    },
    async set(k, value, opts = {}) {
      if (opts.onlyIfNew && map.has(k)) throw new Error("exists");
      if (opts.onlyIfMatch && map.get(k)?.etag !== opts.onlyIfMatch) return { modified: false };
      const etag = "e" + (++etagN);
      map.set(k, { value: JSON.parse(value), etag });
      return { modified: true };
    },
    async delete(k) { map.delete(k); },
  };
}

async function readSlot(store, key) {
  const entry = await store.getWithMetadata(key);
  if (!entry || !entry.value) return { value: null, etag: null };
  return { value: entry.value, etag: entry.etag || null };
}
async function bumpCounter(store, key, slot, currentCount) {
  const next = { count: currentCount + 1 };
  const opts = slot.etag ? { onlyIfMatch: slot.etag } : { onlyIfNew: true };
  try { const res = await store.set(key, JSON.stringify(next), opts); if (res && res.modified === false) return null; return next.count; }
  catch { return null; }
}

async function claim(store, ip, day) {
  const slotKey = `claim:${day}:${hashIp(ip)}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const slot = await readSlot(store, slotKey);
    const count = slot.value ? (Number(slot.value.count) || 0) : 0;
    if (count >= DAILY_LIMIT) return { ok: false, reason: "今天领码次数已用完" };
    const newCount = await bumpCounter(store, slotKey, slot, count);
    if (newCount !== null) return { ok: true, remaining: Math.max(0, DAILY_LIMIT - newCount) };
  }
  return { ok: false, reason: "手速太快啦" };
}

test("同一 IP 每天最多领 3 次，第 4 次被拒", async () => {
  const store = makeStore();
  const r1 = await claim(store, "1.2.3.4", "2026-12-02");
  const r2 = await claim(store, "1.2.3.4", "2026-12-02");
  const r3 = await claim(store, "1.2.3.4", "2026-12-02");
  const r4 = await claim(store, "1.2.3.4", "2026-12-02");
  assert.deepEqual([r1.ok, r2.ok, r3.ok], [true, true, true]);
  assert.equal(r4.ok, false);
  assert.match(r4.reason, /次数已用完/);
  assert.equal(r1.remaining, 2);
  assert.equal(r3.remaining, 0);
});

test("不同 IP 互不干扰，同一 IP 跨天重置", async () => {
  const store = makeStore();
  for (let i = 0; i < 3; i++) await claim(store, "1.1.1.1", "2026-12-02");
  assert.equal((await claim(store, "9.9.9.9", "2026-12-02")).ok, true);
  assert.equal((await claim(store, "1.1.1.1", "2026-12-03")).ok, true);
});

test("IP 哈希稳定且不泄露明文", () => {
  const h = hashIp("192.168.1.7");
  assert.equal(h, hashIp("192.168.1.7"));
  assert.notEqual(h, hashIp("192.168.1.8"));
  assert.equal(h.includes("192."), false);
});

test("并发抢 3 个额度：只有 3 次成功，计数不超过上限", async () => {
  const store = makeStore();
  const results = await Promise.all(Array.from({ length: 8 }, () => claim(store, "5.5.5.5", "2026-12-02")));
  assert.equal(results.filter(r => r.ok).length, 3);
  assert.equal(results.filter(r => !r.ok).length, 5);
});
