/* Messenger — trạng thái và dữ liệu "Quản lý chat" dùng chung với Zalo (thẻ, mẫu, ghi chú, đơn, hẹn giờ).
   Dữ liệu ở máy chủ /api/zcrm/* theo khoá "<accountId>|<threadId>", cùng bộ thẻ / mẫu / thư viện với Zalo. */
const { api, esc, toast } = window.__app;

/** Trạng thái phần quản lý của khung Messenger (khung chat gốc giữ S riêng trong fbchat.js). */
export const C = {
  crm: null,
  tagFilter: "",
  staff: localStorage.getItem("zc.staff") || "",           // dùng chung "Bạn là" với Zalo
  panel: localStorage.getItem("fbc.panel") === "1",
  panelTab: "info",
  tagBarHidden: localStorage.getItem("zc.tagbar") === "1",
  extra: {},       // key → { notes, orders, tags }
  sched: {},       // key → tin hẹn giờ đang chờ
  find: "", findOn: false,
  pop: null,       // { type: "tpl", q }
  files: [],       // ảnh chờ gửi: { lib: id, name } | { file: File, name, url }
};

/** Khung chat gốc đăng ký các hàm nó có, để module này không phụ thuộc ngược vào fbchat.js. */
export const ctx = { S: null, threads: () => [], repaint: () => {}, reload: async () => {} };
export const current = () => ctx.threads().find((t) => t.key === ctx.S?.sel);

/** Chỉ cuộc có mã thread mới gắn thẻ / ghi chú được (nick cá nhân đôi khi chỉ có tên người gửi). */
export const canCrm = (key) => /^[\w-]+\|[\w.:-]{1,80}$/.test(String(key || ""));
/** Ảnh gửi được qua Page (Graph API); nick cá nhân thì không. */
export const canImage = (t) => t?.items?.some((x) => x.via === "graph");

export function visibleTags() {
  const tags = C.crm?.tags || [];
  return tags.filter((t) => t.kind !== "chi-dinh" || !C.staff || (t.staffIds || []).includes(C.staff));
}
export function tagsOf(key) {
  const ids = C.crm?.threadTags?.[key] || [];
  return visibleTags().filter((t) => ids.includes(t.id));
}
export const chip = (t) => `<span data-no-i18n class="zc-tag" style="--tg:${esc(t.color)}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</span>`;
export const counts = (key) => C.crm?.counts?.[key] || {};

export async function loadCrm() {
  try { C.crm = await api("GET", "/api/zcrm/state"); }
  catch { C.crm = { tags: [], threadTags: {}, staff: [], templates: [], banned: [], counts: {}, orderStatus: {} }; }
  return C.crm;
}
export async function loadExtra(key) {
  if (!canCrm(key)) return;
  try {
    const [extra, sched] = await Promise.all([
      api("GET", `/api/zcrm/thread?key=${encodeURIComponent(key)}`),
      api("GET", `/api/zcrm/scheduled?key=${encodeURIComponent(key)}`),
    ]);
    C.extra[key] = extra;
    C.sched[key] = sched.filter((s) => s.status === "cho");
    ctx.repaint();
  } catch (err) { toast(err.message, "bad"); }
}

/** Từ khoá cấm có trong câu (cảnh báo trước khi gửi; máy chủ vẫn chặn lần nữa). */
export function bannedHit(text) {
  const s = String(text || "").toLowerCase();
  return (C.crm?.banned || []).find((w) => w && s.includes(String(w).toLowerCase())) || "";
}
