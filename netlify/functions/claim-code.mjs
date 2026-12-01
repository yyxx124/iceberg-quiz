import {
  getCodesStore, json, randomCode,
} from "./_lib.mjs";

/**
 * 自助领码（无需管理密码，供小红书引流页调用）
 * POST /api/claim-code  → 自动生成一个可用 1 次的兑换码
 *
 * 防刷：按客户端 IP + 日期限领，同一 IP 每天最多 DAILY_LIMIT 个；
 *      用 Blobs 的 onlyIfNew / onlyIfMatch 原子写，避免并发绕过限额。
 */
const DAILY_LIMIT = 3;

/** 简单稳定的 IP 哈希（不留存明文 IP） */
function hashIp(raw) {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** 读取槽位的值与 etag；不存在返回 { value:null, etag:null } */
async function readSlot(store, key) {
  try {
    const entry = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
    // @netlify/blobs 返回字段是 data（不是 value）
    if (!entry || !entry.data) return { value: null, etag: null };
    const etag = entry.etag || (entry.metadata && entry.metadata.etag) || null;
    return { value: entry.data, etag };
  } catch { return { value: null, etag: null }; }
}

/** 尝试原子推进计数；成功返回新计数，并发冲突返回 null */
async function bumpCounter(store, key, slot, currentCount) {
  const next = { count: currentCount + 1, day: new Date().toISOString().slice(0, 10) };
  const opts = slot.etag ? { onlyIfMatch: slot.etag } : { onlyIfNew: true };
  try {
    const res = await store.set(key, JSON.stringify(next), opts);
    if (res && res.modified === false) return null;
    return next.count;
  } catch {
    // onlyIfNew 冲突时会抛错，视为一次并发冲突
    return null;
  }
}

export default async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "仅支持 POST" }, 405);

  // Netlify 注入的真实客户端 IP；降级用转发头
  const ip = req.headers.get("x-nf-client-connection-ip")
    || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim()
    || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const ipHash = hashIp(ip);
  const slotKey = `claim:${day}:${ipHash}`;
  const store = getCodesStore();

  try {
    // 1) 原子计数，冲突最多重试 4 次
    let newCount = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const slot = await readSlot(store, slotKey);
      const count = slot.value && typeof slot.value === "object" ? (Number(slot.value.count) || 0) : 0;
      if (count >= DAILY_LIMIT) {
        return json({ ok: false, reason: "今天领码次数已用完，明天再来吧～", limit: true }, 429);
      }
      newCount = await bumpCounter(store, slotKey, slot, count);
      if (newCount !== null) break;
    }
    if (newCount === null) {
      return json({ ok: false, reason: "手速太快啦，请稍后再试" }, 429);
    }

    // 2) 生成兑换码（可用 1 次）
    let code = randomCode("ICE", 8);
    for (let t = 0; t < 5 && (await store.get(code)); t++) code = randomCode("ICE", 8);
    const rec = {
      code, maxUses: 1, used: 0, enabled: true,
      createdAt: new Date().toISOString(),
      batchId: "CLAIM", note: "自助领码",
    };
    await store.set(code, JSON.stringify(rec), { onlyIfNew: true });

    return json({ ok: true, code, remaining: Math.max(0, DAILY_LIMIT - newCount) });
  } catch (e) {
    return json({ ok: false, reason: "领码失败：" + (e && e.message ? e.message : "未知错误") }, 500);
  }
};

export const config = { path: "/api/claim-code" };
