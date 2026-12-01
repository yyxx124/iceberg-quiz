import {
  getCodesStore, json, readBody, readEntry,
  checkAdmin, normalizeCode, randomCode,
} from "./_lib.mjs";

/**
 * 后台兑换码管理（需 x-admin-key 请求头 = 环境变量 ADMIN_PASSWORD）
 *
 * POST /api/admin-codes  body: { action, ... }
 *   action = list    列出全部兑换码
 *   action = create  批量创建 { count, maxUses, prefix, note }
 *   action = update  修改单个 { code, patch:{ maxUses, enabled, note, used } }
 *   action = delete       删除 { code }
 *   action = batchDelete  批量删除 { codes:[...] } 或 { prefix }
 *   action = stats        汇总统计
 */
export default async (req) => {
  if (!checkAdmin(req)) return json({ ok: false, reason: "未授权：管理密码不正确或未配置" }, 401);
  if (req.method !== "POST") return json({ ok: false, reason: "仅支持 POST" }, 405);

  const body = await readBody(req);
  const action = String(body.action || "list");
  const store = getCodesStore();

  try {
    if (action === "list") {
      const { blobs } = await store.list();
      const raw = await Promise.all(
        blobs.map(async (b) => {
          try {
            const rec = await store.get(b.key, { type: "json" });
            const data = typeof rec === "string" ? JSON.parse(rec) : rec;
            // 跳过空值/脏数据，避免 sort 时读 createdAt 报错
            return data && typeof data === "object" && data.code ? data : null;
          } catch { return null; }
        })
      );
      const codes = raw.filter(Boolean);
      codes.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      return json({ ok: true, codes });
    }

    if (action === "stats") {
      const { blobs } = await store.list();
      let total = 0, active = 0, exhausted = 0, disabled = 0, uses = 0;
      await Promise.all(
        blobs.map(async (b) => {
          let r;
          try {
            const rec = await store.get(b.key, { type: "json" });
            r = typeof rec === "string" ? JSON.parse(rec) : rec;
          } catch { return; }
          // 跳过无 code 的记录（如自助领码的限流槽位 claim:日期:ipHash），
          // 否则会把限流槽位误算成一个「已用完」的兑换码，导致统计虚高
          if (!r || typeof r !== "object" || !r.code) return;
          total++; uses += Number(r.used) || 0;
          if (r.enabled === false) disabled++;
          else if ((Number(r.used) || 0) >= (Number(r.maxUses) || 0)) exhausted++;
          else active++;
        })
      );
      return json({ ok: true, stats: { total, active, exhausted, disabled, uses } });
    }

    if (action === "create") {
      const count = Math.min(Math.max(parseInt(body.count, 10) || 1, 1), 500);
      const maxUses = Math.min(Math.max(parseInt(body.maxUses, 10) || 1, 1), 10000);
      const prefix = String(body.prefix || "ICE").slice(0, 12);
      const note = String(body.note || "").slice(0, 200);
      const batchId = "B" + Date.now().toString(36).toUpperCase();
      const created = [];
      for (let i = 0; i < count; i++) {
        let code = randomCode(prefix, 8);
        // 极小概率撞码，最多换 5 次
        for (let t = 0; t < 5 && (await store.get(code)); t++) code = randomCode(prefix, 8);
        const rec = {
          code, maxUses, used: 0, enabled: true,
          createdAt: new Date().toISOString(), batchId, note,
        };
        await store.set(code, JSON.stringify(rec), { onlyIfNew: true });
        created.push(rec);
      }
      return json({ ok: true, created, batchId });
    }

    if (action === "update") {
      const code = normalizeCode(body.code);
      if (!code) return json({ ok: false, reason: "缺少兑换码" }, 400);
      const entry = await readEntry(store, code);
      if (!entry) return json({ ok: false, reason: "兑换码不存在" }, 404);
      const patch = body.patch || {};
      const updated = { ...entry.data };
      if (patch.maxUses !== undefined) updated.maxUses = Math.min(Math.max(parseInt(patch.maxUses, 10) || 1, 1), 10000);
      if (patch.used !== undefined) updated.used = Math.min(Math.max(parseInt(patch.used, 10) || 0, 0), Number(updated.maxUses) || 0);
      if (patch.enabled !== undefined) updated.enabled = !!patch.enabled;
      if (patch.note !== undefined) updated.note = String(patch.note).slice(0, 200);
      await store.set(code, JSON.stringify(updated), { onlyIfMatch: entry.etag || undefined });
      return json({ ok: true, record: updated });
    }

    if (action === "delete") {
      const code = normalizeCode(body.code);
      if (!code) return json({ ok: false, reason: "缺少兑换码" }, 400);
      await store.delete(code);
      return json({ ok: true, deleted: code });
    }

    if (action === "batchDelete") {
      const rawCodes = Array.isArray(body.codes) ? body.codes : [];
      const rawPrefix = normalizeCode(body.prefix || "");
      if (!rawCodes.length && !rawPrefix) {
        return json({ ok: false, reason: "请先勾选兑换码或填写前缀" }, 400);
      }
      // 防呆：前缀太短时可能误删大量码，要求至少 2 个字符
      if (rawPrefix && rawPrefix.length < 2) {
        return json({ ok: false, reason: "前缀至少需要 2 个字符" }, 400);
      }
      // 收集要删除的 key：勾选的码 + 匹配前缀的码
      const targets = new Set(rawCodes.map(normalizeCode).filter(Boolean));
      if (rawPrefix) {
        const { blobs } = await store.list();
        for (const b of blobs) {
          if (normalizeCode(b.key).startsWith(rawPrefix)) targets.add(b.key);
        }
      }
      if (!targets.size) return json({ ok: false, reason: "没有找到匹配的兑换码" }, 404);
      if (targets.size > 500) {
        return json({ ok: false, reason: "单次最多删除 500 个，请缩小前缀范围或分批勾选" }, 400);
      }
      let deleted = 0;
      for (const code of targets) {
        try { await store.delete(code); deleted++; } catch { /* 跳过删除失败的项 */ }
      }
      return json({ ok: true, deleted });
    }

    return json({ ok: false, reason: "未知操作：" + action }, 400);
  } catch (e) {
    return json({ ok: false, reason: "服务器错误：" + (e && e.message ? e.message : "未知错误") }, 500);
  }
};

export const config = { path: "/api/admin-codes" };
