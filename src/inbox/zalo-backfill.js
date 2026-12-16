/**
 * Lấy bù tin và cảm xúc Zalo lỡ lúc app tắt / mất mạng (requestOldMessages, requestOldReactions).
 *
 * Zalo trả khoảng 50 mục mỗi lượt, CŨ TRƯỚC, tính từ SAU mốc lastId. Không gửi mốc thì Zalo trả từ đầu
 * kho lưu (~2 tuần trước) chứ không phải tin vừa lỡ. Vì vậy:
 *  - Mốc lưu riêng cho chat riêng / nhóm, và CHỈ tiến theo các lượt lấy bù, không theo tin trực tiếp:
 *    tin mới tới ngay lúc vừa nối lại không thể đẩy mốc nhảy qua khúc tin lỡ.
 *  - Xin tiếp từ mã lớn nhất của lô, tới khi hết tin hoặc chạm trần. Tin trùng do nơi lưu tự bỏ qua.
 * Mã tin dài hơn số an toàn của JS → giữ dạng chuỗi, so bằng BigInt.
 */
export const MAX_PAGES = 40;
const isId = (v) => /^\d+$/.test(String(v ?? "")) && String(v) !== "0";
export function maxId(ids) {
  let top = "";
  for (const v of ids) if (isId(v) && (!top || BigInt(v) > BigInt(top))) top = String(v);
  return top;
}

/**
 * listener    api.listener của zca-js
 * cursors     object lưu lâu dài: { user, group, userReact, groupReact } (sửa tại chỗ, rồi gọi save)
 * firstCursor (type) => mã tin lớn nhất đã có, dùng khi chưa có mốc lưu
 * onMessage   (tin, { first }) => true nếu là tin mới; first = chưa từng có mốc nào
 * onReactions (danh sách) => void
 */
export function createBackfill({ listener, cursors, save, firstCursor, onMessage, onReactions, onProgress = () => {}, isCurrent = () => true, timeout = 20_000, gap = 300 }) {
  let waiter = null, active = null, reactOff = false;

  const ask = (kind, type, lastId) => new Promise((resolve) => {
    const w = { kind, type, resolve: (v) => { clearTimeout(t); if (waiter === w) waiter = null; resolve(v); } };
    const t = setTimeout(() => w.resolve(null), timeout);
    waiter = w;
    try { kind === "msg" ? listener.requestOldMessages(type, lastId) : listener.requestOldReactions(type, lastId); } catch { w.resolve(null); }
  });
  const answer = (kind, type, list) => {
    if (waiter?.kind !== kind || waiter.type !== type) return false;
    waiter.resolve(list);
    return true;
  };
  listener.on("old_messages", (list, type) => {
    // Lô về muộn (đã hết giờ chờ): vẫn lưu, chỉ không dùng để dời mốc.
    if (!answer("msg", Number(type), list)) for (const m of list) onMessage(m, { first: false });
  });
  listener.on("old_reactions", (list, isGroup) => { if (!answer("react", isGroup ? 1 : 0, list)) onReactions(list); });

  async function walk(kind, type) {
    const name = type === 1 ? "group" : "user", key = kind === "msg" ? name : `${name}React`;
    let cur = cursors[key] || (kind === "msg" ? firstCursor(type) : "") || "";
    const first = !cur;
    const out = { got: 0, added: 0, pages: 0, last: 0, truncated: false, ok: false };
    while (isCurrent()) {
      const list = await ask(kind, type, cur || null);
      if (!list || !isCurrent()) break;
      out.pages++;
      out.got += list.length;
      if (kind === "msg") for (const m of list) { if (onMessage(m, { first })) out.added++; out.last = Math.max(out.last, Number(m.data?.ts) || 0); }
      else if (list.length) onReactions(list);
      const next = maxId(list.map((x) => x.data?.msgId));
      if (!next || (cur && BigInt(next) <= BigInt(cur))) {
        out.ok = true;
        if (cur && !cursors[key]) { cursors[key] = cur; save(); }
        break;
      }
      cursors[key] = cur = next;
      save();
      if (out.pages >= MAX_PAGES) { out.ok = out.truncated = true; break; }
      await new Promise((r) => setTimeout(r, gap));
    }
    return out;
  }

  return {
    /** Chạy một lượt bù (tin trước, cảm xúc sau). Đang chạy dở thì trả về đúng lượt đó. */
    run() {
      return (active ||= (async () => {
        const out = {};
        for (const type of [0, 1]) { const k = type === 1 ? "group" : "user"; out[k] = await walk("msg", type); onProgress(k, out[k]); }
        for (const type of [0, 1]) if (!reactOff) await walk("react", type);
        return out;
      })().finally(() => { active = null; }));
    },
    /** SDK báo lỗi khi đọc câu trả lời của lượt bù: bỏ lượt đó, không cần ngắt kết nối. Trả true nếu đã xử lý. */
    failed(e) {
      if (!waiter || !(e instanceof Error)) return false; // lỗi mạng của ws là ErrorEvent → để nơi gọi ngắt kết nối
      if (waiter.kind === "react") reactOff = true;
      waiter.resolve(null);
      return true;
    },
  };
}
