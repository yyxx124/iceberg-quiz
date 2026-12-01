import { getStore } from "@netlify/blobs";

/** 兑换码数据仓库（Netlify Blobs，Functions 内零配置） */
export const STORE_NAME = "iceberg-codes";
export const getCodesStore = () => getStore(STORE_NAME);

/** 统一 JSON 响应 */
export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      ...extraHeaders,
    },
  });
}

/** 规范化兑换码：去空格、转大写、只留字母数字和连字符 */
export function normalizeCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

/** 恒定时间比较，避免时序侧信道 */
function safeEqual(a, b) {
  const x = String(a || ""), y = String(b || "");
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** 后台鉴权：请求头 x-admin-key 必须等于环境变量 ADMIN_PASSWORD */
export function checkAdmin(req) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return false; // 未配置管理密码时，拒绝一切管理操作
  const provided = req.headers.get("x-admin-key") || "";
  return safeEqual(provided, expected);
}

/** 生成随机兑换码，例如 ICE-7F3K9Q2M */
export function randomCode(prefix = "ICE", length = 8) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混淆的 I/O/0/1
  let s = "";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  for (const b of bytes) s += chars[b % chars.length];
  const p = String(prefix || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return p ? `${p}-${s}` : s;
}

/** 读取某条兑换码记录（含 etag），不存在返回 null */
export async function readEntry(store, code) {
  const entry = await store.getWithMetadata(code, { type: "json", consistency: "strong" });
  // @netlify/blobs 的 getWithMetadata 返回 { data, etag, metadata }，注意是 data 不是 value
  if (!entry || !entry.data) return null;
  const data = typeof entry.data === "string" ? JSON.parse(entry.data) : entry.data;
  const etag = entry.etag || (entry.metadata && entry.metadata.etag) || null;
  return { data, etag };
}

/** 从 fetch 请求里解析 JSON body，失败返回 {} */
export async function readBody(req) {
  try { return await req.json(); } catch { return {}; }
}
