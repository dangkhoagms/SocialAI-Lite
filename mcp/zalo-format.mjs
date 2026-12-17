/** Hiển thị gọn cho MCP Zalo: hộp thư và cuộc trò chuyện thành chữ ngắn thay cho JSON dài. */
const MEDIA = { photo: "[ảnh]", video: "[video]", file: "[tệp]", sticker: "[sticker]", call: "[cuộc gọi]" };
const two = (n) => String(n).padStart(2, "0");
export const time = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? "?" : `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const flat = (s) => String(s || "").replace(/\s*\n\s*/g, " / ");
export function line(m) {
  const tag = m.media ? `${MEDIA[m.media] || `[${m.media}]`}${m.file ? ` ${m.file}` : ""} ` : "";
  return `${m.status === "new" ? "*" : " "}${time(m.at)} ${m.who}: ${m.quote ? `(↩ ${flat(m.quote)}) ` : ""}${tag}${flat(m.text)}${m.url ? ` <${m.url}>` : ""} · ${m.itemId}`;
}
const kind = (t) => (t.group ? "nhóm" : "riêng");
const names = (l) => l.map((t) => `${t.name} (${t.unread})`).join(", ");

export function inboxText(r) {
  const out = [`Kết nối: ${r.accounts.map((a) => `${a.label}=${a.live}${a.error ? ` (${a.error})` : ""}${a.note ? ` (${a.note})` : ""}`).join(", ") || "chưa có tài khoản Zalo"}`];
  if (r.previous) out.push(`Lần đọc trước: ${time(r.previous)}`);
  out.push(`== ${r.fresh.length} cuộc có tin mới, ${r.pending.length} cuộc còn treo`);
  for (const t of r.fresh) out.push(`• ${t.name} [${kind(t)}] ${t.unread} chưa xử lý · key=${t.key}`, ...t.messages.map((m) => `   ${line(m)}`));
  if (r.pending.length) out.push("-- còn treo từ trước:", ...r.pending.map((t) => `  · ${t.name} [${kind(t)}] ${t.unread} tin · key=${t.key} · ${line(t.last).trim()}`));
  if (r.noise.length) out.push(`-- nhóm chỉ có ảnh / link / tin rao: ${names(r.noise)}`);
  if (r.skipped.length) out.push(`-- bỏ qua theo danh sách: ${names(r.skipped)}`);
  return out.join("\n");
}
export function threadText(r) {
  if (r.choose) return `${r.total} người / nhóm khớp, hỏi người dùng chọn ai:\n${peopleText({ total: r.total, items: r.choose })}`;
  const flags = [r.tags.length && `thẻ: ${r.tags.join(", ")}`, r.pinned && "đã ghim", r.muted && "tắt thông báo", r.ai === "off" && "AI tắt"].filter(Boolean).join(" · ");
  const out = [`${r.name} [${kind(r)}] · ${r.unread} chưa xử lý / ${r.total} tin đã lưu · key=${r.key}${flags ? ` · ${flags}` : ""}`];
  for (const n of r.notes) out.push(`ghi chú ${time(n.at)}${n.by ? ` (${n.by})` : ""}: ${flat(n.text)} · ${n.id}`);
  for (const o of r.orders) out.push(`đơn: ${o.title} · SL ${o.qty} · ${Number(o.amount).toLocaleString("vi-VN")}đ · ${o.status}${o.note ? ` · ${o.note}` : ""} · ${o.id}`);
  for (const s of r.scheduled) out.push(`hẹn gửi ${time(s.at)}: ${flat(s.text)} · ${s.id}`);
  return [...out, "-- tin (cũ → mới, * = chưa xử lý, mã cuối dòng = itemId):", ...r.messages.map(line)].join("\n");
}
export const peopleText = (r) => [...r.items.map((p) => `• ${p.name}${p.alt && p.alt !== p.name ? ` (${p.alt})` : ""} [${p.group ? `nhóm${p.members ? ` ${p.members} người` : ""}` : "riêng"}]${p.phone ? ` · ${p.phone}` : ""}${p.last ? ` · tin cuối ${time(p.last)}` : ""} · key=${p.key}`), ...(r.total > r.items.length ? [`… còn ${r.total - r.items.length} kết quả`] : [])].join("\n") || "Không thấy ai.";
export const searchText = (r) => (r.total ? [`${r.total} tin khớp${r.total > r.items.length ? `, hiện ${r.items.length} tin mới nhất` : ""}:`, ...r.items.map((m) => `• ${m.thread} · key=${m.key}\n   ${line(m)}`)].join("\n") : "Không có tin nào khớp.");
