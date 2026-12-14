/**
 * Đọc thêm thông tin từ một tin Zalo (zca-js) để khung chat làm được như Zalo:
 *   zq      — mã tin để trả lời trích dẫn (quote) và thả cảm xúc về sau
 *   quote   — tin này đang trả lời tin nào (hiện khung trích dẫn trong bong bóng)
 *   reacts  — cảm xúc mọi người thả vào tin: { <uid hoặc "me">: "<mã icon Zalo>" }
 * Chỉ là hàm thuần (không đọc/ghi kho dữ liệu) để inbox.js và zcrm/ dùng chung.
 */

/** Mã cảm xúc hay dùng của Zalo → emoji hiện trên máy (khớp Reactions của zca-js). */
export const REACTION_EMOJI = { "/-heart": "❤️", "/-strong": "👍", ":>": "😆", ":o": "😮", ":-((": "😢", ":-h": "😡", ":-*": "😘", ":')": "😂", "/-rose": "🌹", "/-ok": "👌", "/-thanks": "🙏", "_()_": "🙏" };
export const QUICK_REACTIONS = ["/-heart", "/-strong", ":>", ":o", ":-((", ":-h"];

/** Thông tin tối thiểu để sau này trả lời trích dẫn / thả cảm xúc vào tin này. */
export function quoteRef(d, ownId = "", isSelf = false) {
  if (!d?.msgId) return undefined;
  const ref = {
    msgId: String(d.msgId),
    cliMsgId: String(d.cliMsgId || ""),
    uidFrom: String(isSelf ? ownId || d.uidFrom || "" : d.uidFrom || ""),
    msgType: String(d.msgType || "webchat"),
    ts: String(d.ts || ""),
    ttl: Number(d.ttl) || 0,
  };
  const c = d.content;
  // Ảnh / tệp: Zalo cần nội dung gốc để trích dẫn. Bỏ qua nếu quá lớn.
  if (c && typeof c === "object") { const s = JSON.stringify(c); if (s.length < 4000) ref.content = c; }
  if (d.propertyExt) { const s = JSON.stringify(d.propertyExt); if (s.length < 2000) ref.propertyExt = d.propertyExt; }
  return ref;
}

/** Tin này trả lời tin nào: { from, ownerId, text, msgId } để vẽ khung trích dẫn. */
export function quotedOf(q) {
  if (!q || (!q.globalMsgId && !q.msg && !q.attach)) return undefined;
  let text = typeof q.msg === "string" ? q.msg : "";
  if (!text && q.attach) {
    try {
      const a = typeof q.attach === "string" ? JSON.parse(q.attach) : q.attach;
      text = a?.title || a?.description || (a?.thumbUrl || a?.href || a?.oriUrl ? "[Hình ảnh]" : "[Tệp đính kèm]");
    } catch { text = "[Tệp đính kèm]"; }
  }
  return { from: String(q.fromD || ""), ownerId: String(q.ownerId || ""), text: String(text || "").slice(0, 300), msgId: String(q.globalMsgId || "") };
}

/** Tham số `quote` cho api.sendMessage từ một tin đã lưu trong hộp thư. */
export function quotePayload(it, ownId = "") {
  const r = it?.zq;
  const msgId = r?.msgId || String(it?.key || "").split(":").pop();
  if (!/^\d+$/.test(String(msgId || ""))) throw new Error("tin này không trả lời trích dẫn được");
  const uidFrom = r?.uidFrom && r.uidFrom !== "0" ? r.uidFrom : it.fromMe ? ownId : it.authorId || "";
  return {
    content: r?.content ?? String(it.text || ""),
    msgType: r?.content ? r.msgType : "webchat",
    propertyExt: r?.propertyExt,
    uidFrom: String(uidFrom),
    msgId: String(msgId),
    cliMsgId: String(r?.cliMsgId || msgId),
    ts: String(r?.ts || Date.parse(it.at) || Date.now()),
    ttl: Number(r?.ttl) || 0,
  };
}

/** Sự kiện cảm xúc của zca-js → danh sách { msgId, who, icon } (icon rỗng = gỡ cảm xúc). */
export function reactionChanges(r) {
  const d = r?.data || {}, c = d.content || {};
  const who = r?.isSelf ? "me" : String(d.uidFrom || "");
  const icon = Number(c.rType) === -1 ? "" : String(c.rIcon || "");
  return (c.rMsg || []).map((m) => ({ msgId: String(m.gMsgID || ""), who, icon })).filter((x) => x.msgId && x.who);
}

/** Gắn / gỡ một cảm xúc vào danh sách cảm xúc của tin. */
export function applyReaction(reacts = {}, who, icon) {
  const out = { ...reacts };
  if (icon) out[who] = icon; else delete out[who];
  return out;
}
