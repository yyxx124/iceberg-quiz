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
 *   action = delete  删除 { code }
 *   action = stats   汇总统计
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
          if (!r || typeof r !== "object") return;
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

    return json({ ok: false, reason: "未知操作：" + action }, 400);
  } catch (e) {
    return json({ ok: false, reason: "服务器错误：" + (e && e.message ? e.message : "未知错误") }, 500);
  }
};

export const config = { path: "/api/admin-codes" };
