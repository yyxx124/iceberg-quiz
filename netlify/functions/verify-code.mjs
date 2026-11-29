import { getCodesStore, json, normalizeCode, readEntry } from "./_lib.mjs";

/**
 * 兑换码验证 + 原子扣次数
 * POST /api/verify-code  body: { code: "ICE-XXXX" }
 * 返回: { ok, remaining, reason? }
 *
 * 并发安全：读取记录时取 etag，写回时用 onlyIfMatch 做乐观锁；
 * 若被并发修改则重试，避免超发。
 */
export default async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "仅支持 POST" }, 405);

  let body;
  try { body = await req.json(); } catch { return json({ ok: false, reason: "请求格式错误" }, 400); }

  const code = normalizeCode(body.code);
  if (!code) return json({ ok: false, reason: "请输入兑换码" }, 400);

  const store = getCodesStore();
  const MAX_RETRY = 6;

  for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
    const entry = await readEntry(store, code);

    if (!entry) return json({ ok: false, reason: "兑换码不存在，请检查后重试" }, 404);

    const rec = entry.data;
    if (rec.enabled === false) return json({ ok: false, reason: "该兑换码已停用，请联系管理员" }, 403);

    const maxUses = Number(rec.maxUses) || 0;
    const used = Number(rec.used) || 0;
    if (used >= maxUses) return json({ ok: false, reason: "该兑换码使用次数已用完", remaining: 0 }, 410);

    const updated = {
      ...rec,
      used: used + 1,
      lastUsedAt: new Date().toISOString(),
    };

    // 乐观锁写回：只有 etag 未变（无人并发修改）时才成功
    let result;
    try {
      result = await store.set(code, JSON.stringify(updated), {
        onlyIfMatch: entry.etag || undefined,
      });
    } catch (e) {
      // 某些版本在 etag 不匹配时抛错，视为冲突并重试
      result = { modified: false };
    }

    if (result && result.modified !== false) {
      return json({
        ok: true,
        code,
        remaining: Math.max(0, maxUses - used - 1),
        maxUses,
      });
    }
    // 冲突，重试
  }

  return json({ ok: false, reason: "当前较繁忙，请稍后再试" }, 429);
};

export const config = { path: "/api/verify-code" };
