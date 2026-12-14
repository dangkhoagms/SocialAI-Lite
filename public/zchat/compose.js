/* Ô soạn tin: tệp đính kèm, ảnh thư viện, gửi tin, chèn tin nhắn mẫu, định dạng chữ. */
const { $, api, toast } = window.__app;
import { readB64, grow } from "./util.js";
import { S, threads, current, bannedHit } from "./state.js";
import { keepDraft } from "./render.js";

export function clearFiles() { for (const f of S.files) if (f.url) URL.revokeObjectURL(f.url); S.files = []; }

export function addFiles(list) {
  keepDraft(() => {
    for (const f of list) {
      if (S.files.length >= 10) { toast("Tối đa 10 tệp mỗi lần", "bad"); break; }
      if (f.size > 50 * 1048576) { toast(`${f.name} quá 50MB`, "bad"); continue; }
      S.files.push({ file: f, name: f.name, size: f.size, type: f.type || "", url: f.type?.startsWith("image/") ? URL.createObjectURL(f) : "" });
    }
  });
}

/** Ảnh từ thư viện → thêm vào ô soạn như tệp chọn từ máy. */
export async function addLibraryImages(items) {
  const files = [];
  for (const it of items) {
    try {
      const r = await fetch(`/api/zcrm/library/${encodeURIComponent(it.id)}/file`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = await r.blob();
      files.push(new File([b], it.name, { type: b.type }));
    } catch (e) { toast(`Không lấy được ảnh ${it.name}: ${e.message}`, "bad"); }
  }
  if (files.length) addFiles(files);
}

export async function sendFiles(root, text) {
  const ta = $("#zc-input"), btn = $(".zc-send", root);
  const nc = S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat : null;
  const iid = ta?.dataset.target;
  if (!nc && !iid) return toast("Không tìm thấy tin để trả lời", "bad");
  btn.disabled = true; ta.disabled = true;
  try {
    toast(`Đang gửi ${S.files.length} tệp…`, "info");
    const files = [];
    for (const f of S.files) files.push({ name: f.name, data: await readB64(f.file) });
    if (nc) await api("POST", "/api/inbox/zalo-send", { accountId: nc.accountId, threadId: nc.id, group: nc.group, text, files });
    else {
      await api("POST", `/api/inbox/${iid}/send-file`, { text, files });
      const t = threads().find((x) => x.key === S.sel);
      if (t) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    }
    clearFiles();
    delete S.drafts[nc ? nc.key : S.sel];
    toast("Đã gửi", "ok");
    if (nc) { S.info[nc.id] ||= { name: nc.name, avatar: nc.avatar, members: nc.members || 0 }; setTimeout(() => window.__zchat.reload(), 1500); }
    else await window.__zchat.reload();
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

/** Tin đang được trả lời trích dẫn trong cuộc đang mở (bấm "Trả lời" trên một tin). */
const quoteId = () => (S.quote && S.quote.key === S.sel ? S.quote.id : "");

export async function send(root) {
  const ta = $("#zc-input");
  const text = ta?.value.trim();
  const hit = bannedHit(text);
  if (hit) return toast(`Tin có từ khoá cấm "${hit}" — sửa lại rồi gửi`, "bad");
  if (S.files.length && quoteId() && text) {
    // Zalo chỉ trích dẫn kèm chữ: gửi chữ (có trích dẫn) trước, ảnh/tệp gửi ngay sau.
    try { await api("POST", `/api/inbox/${ta.dataset.target}/reply`, { text, quoteId: quoteId() }); S.quote = null; ta.value = ""; delete S.drafts[S.sel]; }
    catch (err) { return toast(err.message, "bad"); }
    return sendFiles(root, "");
  }
  if (S.files.length) return sendFiles(root, text || "");
  if (!text) return toast("Tin nhắn đang trống", "bad");
  const iid = ta.dataset.target;
  const btn = $(".zc-send", root);
  const nc = S.newChat && !threads().some((x) => x.key === S.sel) ? S.newChat : null;
  if (nc) {
    btn.disabled = true; ta.disabled = true;
    try {
      await api("POST", "/api/inbox/zalo-send", { accountId: nc.accountId, threadId: nc.id, group: nc.group, text });
      delete S.drafts[nc.key];
      S.info[nc.id] ||= { name: nc.name, avatar: nc.avatar, members: nc.members || 0 };
      toast("Đã gửi", "ok");
      // Zalo báo lại tin vừa gửi sau ít giây → cuộc trò chuyện xuất hiện trong hộp thư.
      setTimeout(() => window.__zchat.reload(), 1500);
    } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
    return;
  }
  if (!iid) return toast("Không tìm thấy tin để trả lời", "bad");
  btn.disabled = true; ta.disabled = true;
  try {
    const q = quoteId();
    await api("POST", `/api/inbox/${iid}/reply`, { text, ...(q ? { quoteId: q } : {}) });
    if (q) S.quote = null;
    const t = threads().find((x) => x.key === S.sel);
    if (t) await api("POST", "/api/inbox/thread-read", { accountId: t.accountId, threadId: t.threadId }).catch(() => {});
    delete S.drafts[S.sel];
    toast("Đã gửi", "ok");
    await window.__zchat.reload();
  } catch (err) { toast(err.message, "bad"); btn.disabled = false; ta.disabled = false; ta.focus(); }
}

/* --------------------------- Tin nhắn mẫu --------------------------- */
export async function applyTemplate(tid) {
  const tp = (S.crm?.templates || []).find((x) => x.id === tid);
  if (!tp) return;
  const cur = current();
  const ta = $("#zc-input");
  const text = tp.text.replace(/\{\{\s*(ten|name)\s*\}\}/gi, cur?.name || "");
  if (ta) { ta.value = S.pop?.type === "tpl" && /^\/\S*$/.test(ta.value.trim()) ? text : (ta.value ? `${ta.value.replace(/\/\S*$/, "")}${text}` : text); S.drafts[S.sel] = ta.value; }
  S.pop = null;
  api("POST", `/api/zcrm/templates/${tid}/used`).catch(() => {});
  const imgs = (tp.imageIds || []).map((id) => (window.__zcrm?.libCache || []).find((l) => l.id === id) || { id, name: `${id}.jpg` });
  if (imgs.length) await addLibraryImages(imgs);
  else keepDraft(() => {});
  const nt = $("#zc-input"); if (nt) { nt.value = S.drafts[S.sel] ?? nt.value; grow(nt); nt.focus(); }
}

export function wrapSelection(mark) {
  const ta = $("#zc-input");
  if (!ta) return;
  const a = ta.selectionStart, b = ta.selectionEnd;
  if (a === b) return toast("Bôi đen chữ cần định dạng trước", "info");
  ta.value = ta.value.slice(0, a) + mark + ta.value.slice(a, b) + mark + ta.value.slice(b);
  S.drafts[S.sel] = ta.value;
  S.pop = null;
  keepDraft(() => {});
}
