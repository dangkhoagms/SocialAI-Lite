/* Hộp thoại phục vụ soạn tin: Tạo/sửa thẻ, Thư viện ảnh, Sticker, Hẹn giờ gửi, Mã QR, Xem tất cả ảnh. */
const { api, esc, toast } = window.__app;
import { ico, store, dialog, closeModal, readB64 } from "./common.js";

const COLORS = ["#1A8FA6", "#E8862A", "#0B63D6", "#F05A28", "#0E8A6A", "#D9539E", "#2C3E5A", "#0F6B2E", "#E8283A", "#7B4BB8"];

/* ----------------------------- Tạo / sửa thẻ ----------------------------- */
export async function tagForm({ tag = null, onSaved } = {}) {
  const staff = await store.staff().catch(() => []);
  const t = tag || { kind: "thuong", color: COLORS[0], staffIds: [] };
  const names = [tag?.name || ""];
  const m = dialog(tag ? "Sửa thẻ" : "Tạo thẻ mới", `<form id="tf">
      <p class="zd-lbl">Phân loại:</p>
      <label class="zd-opt"><input type="radio" name="kind" value="thuong" ${t.kind !== "chi-dinh" ? "checked" : ""}><span><b>Thường</b><br><span class="muted">Mọi nhân viên đều thấy thẻ này.</span></span></label>
      <label class="zd-opt"><input type="radio" name="kind" value="chi-dinh" ${t.kind === "chi-dinh" ? "checked" : ""}><span><b>Chỉ định</b><br><span class="muted">Chỉ nhân viên được chọn (và quản lý) thấy thẻ này.</span></span></label>
      <div id="tf-staff" ${t.kind === "chi-dinh" ? "" : "hidden"} class="zd-staff">${staff.length ? staff.map((s) => `<label><input type="checkbox" value="${esc(s.id)}" ${(t.staffIds || []).includes(s.id) ? "checked" : ""}> ${esc(s.name)}</label>`).join("") : `<span class="muted">Chưa có nhân viên — thêm ở Quản lý Zalo → Quản lý nhân viên.</span>`}</div>
      <p class="zd-lbl">Thông tin thẻ (<span id="tf-n">1</span>/10)</p><div id="tf-names"></div>
      <p class="zd-lbl">Màu sắc:</p><div class="zd-colors">${COLORS.map((c) => `<button type="button" class="zd-color ${c === t.color ? "on" : ""}" style="--c:${c}" data-color="${c}" aria-label="Màu ${c}"></button>`).join("")}</div>
      ${tag ? "" : `<button type="button" class="zd-more" id="tf-more">${ico("plus")} Bấm để thêm nhanh một thẻ khác</button>`}
    </form>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="tf-ok">Xong</button>` });
  let color = t.color;
  const drawNames = () => {
    m.querySelector("#tf-names").innerHTML = names.map((n, i) => `<input class="tf-name" data-i="${i}" maxlength="60" placeholder="Nhập tên thẻ" value="${esc(n)}">`).join("");
    m.querySelector("#tf-n").textContent = names.length;
  };
  drawNames();
  m.oninput = (e) => { if (e.target.matches(".tf-name")) names[Number(e.target.dataset.i)] = e.target.value; };
  m.onchange = (e) => { if (e.target.name === "kind") m.querySelector("#tf-staff").hidden = e.target.value !== "chi-dinh"; };
  m.onclick = (e) => {
    const c = e.target.closest("[data-color]");
    if (c) { color = c.dataset.color; m.querySelectorAll(".zd-color").forEach((x) => x.classList.toggle("on", x === c)); }
    if (e.target.closest("#tf-more") && names.length < 10) { names.push(""); drawNames(); m.querySelector(`.tf-name[data-i="${names.length - 1}"]`).focus(); }
  };
  m.querySelector(".tf-name").focus();
  m.querySelector("#tf-ok").onclick = async (e) => {
    const kind = m.querySelector("input[name=kind]:checked").value;
    const staffIds = [...m.querySelectorAll("#tf-staff input:checked")].map((x) => x.value);
    const list = names.map((n) => n.trim()).filter(Boolean);
    if (!list.length) return toast("Nhập tên thẻ", "bad");
    e.target.disabled = true;
    try {
      const saved = tag ? [await api("PATCH", `/api/zcrm/tags/${tag.id}`, { name: list[0], color, kind, staffIds })] : await api("POST", "/api/zcrm/tags", { names: list, color, kind, staffIds });
      store.forget("tags");
      toast(tag ? "Đã lưu thẻ" : `Đã tạo ${saved.length} thẻ`, "ok");
      closeModal();
      onSaved?.(saved);
    } catch (err) { toast(err.message, "bad"); e.target.disabled = false; }
  };
}

/* ----------------------------- Thư viện ảnh ----------------------------- */
export async function uploadLibrary(files, folder = "") {
  const list = [];
  for (const f of files) list.push({ name: f.name, data: await readB64(f) });
  const r = await api("POST", "/api/zcrm/library", { files: list, folder });
  store.forget("library");
  return r;
}
export async function pickLibrary({ onPick, multi = true, selected = [] } = {}) {
  const sel = new Set(selected);
  const m = dialog("Thư viện hình ảnh", `<div class="zd-row"><select id="pl-folder" aria-label="Thư mục"></select><span class="spacer"></span><button type="button" id="pl-up">${ico("upload")} Tải ảnh lên</button></div><div class="zd-lib" id="pl-grid"><p class="muted">Đang tải…</p></div>`, { cls: "zd-wide", foot: `<span class="muted" id="pl-n"></span><button type="button" data-close>Huỷ</button><button type="button" class="primary" id="pl-ok">Chọn</button>` });
  let lib = [];
  const draw = () => {
    const f = m.querySelector("#pl-folder").value;
    const shown = lib.filter((x) => !f || x.folder === f);
    m.querySelector("#pl-grid").innerHTML = shown.length ? shown.map((x) => `<button type="button" class="zd-img ${sel.has(x.id) ? "on" : ""}" data-img="${esc(x.id)}" title="${esc(x.name)}"><img src="/api/zcrm/library/${esc(x.id)}/file" alt="${esc(x.name)}" loading="lazy"><span>${esc(x.name)}</span></button>`).join("") : `<p class="muted">Chưa có ảnh. Bấm "Tải ảnh lên" để thêm mẫu áo, bảng giá…</p>`;
    m.querySelector("#pl-n").textContent = sel.size ? `Đã chọn ${sel.size} ảnh` : "";
  };
  const load = async (fresh) => {
    lib = await store.library({ fresh });
    const folders = [...new Set(lib.map((x) => x.folder).filter(Boolean))];
    const cur = m.querySelector("#pl-folder").value;
    m.querySelector("#pl-folder").innerHTML = `<option value="">Tất cả thư mục</option>${folders.map((f) => `<option ${f === cur ? "selected" : ""}>${esc(f)}</option>`).join("")}`;
    draw();
  };
  m.querySelector("#pl-folder").onchange = draw;
  m.querySelector("#pl-up").onclick = () => {
    const inp = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: "image/*" });
    inp.onchange = async () => { try { toast("Đang tải ảnh lên…", "info"); await uploadLibrary([...inp.files], m.querySelector("#pl-folder").value); await load(true); } catch (err) { toast(err.message, "bad"); } };
    inp.click();
  };
  m.onclick = (e) => {
    const b = e.target.closest("[data-img]");
    if (!b) return;
    if (!multi) sel.clear();
    sel.has(b.dataset.img) ? sel.delete(b.dataset.img) : sel.add(b.dataset.img);
    draw();
  };
  m.querySelector("#pl-ok").onclick = () => { if (!sel.size) return toast("Chọn ít nhất một ảnh", "bad"); const items = lib.filter((x) => sel.has(x.id)); closeModal(); onPick(items); };
  load(false).catch((err) => toast(err.message, "bad"));
}

/* ----------------------------- Sticker ----------------------------- */
const STICKER_KEYS = ["hi", "cảm ơn", "ok", "yêu", "haha", "buồn", "chúc mừng", "xin lỗi"];
export function pickSticker({ accountId, onPick }) {
  const m = dialog("Sticker", `<form class="zd-row" id="ps-f"><input id="ps-q" type="search" placeholder="Tìm sticker (vd: cảm ơn)" value="hi"><button type="submit">${ico("search")}</button></form>
    <div class="zd-keys">${STICKER_KEYS.map((k) => `<button type="button" class="sm ghost" data-k="${esc(k)}">${esc(k)}</button>`).join("")}</div><div class="zd-stickers" id="ps-grid"></div>`);
  let list = [];
  const search = async (q) => {
    m.querySelector("#ps-grid").innerHTML = `<p class="muted">Đang tìm…</p>`;
    try { list = await api("POST", "/api/zcrm/stickers", { accountId, q }); } catch (err) { list = []; toast(err.message, "bad"); }
    m.querySelector("#ps-grid").innerHTML = list.length ? list.map((s, i) => `<button type="button" data-st="${i}" title="${esc(s.text || "")}"><img src="${esc(s.url)}" alt="${esc(s.text || "sticker")}" referrerpolicy="no-referrer" loading="lazy"></button>`).join("") : `<p class="muted">Không thấy sticker.</p>`;
  };
  m.querySelector("#ps-f").onsubmit = (e) => { e.preventDefault(); search(m.querySelector("#ps-q").value); };
  m.onclick = (e) => {
    const k = e.target.closest("[data-k]");
    if (k) { m.querySelector("#ps-q").value = k.dataset.k; return search(k.dataset.k); }
    const s = e.target.closest("[data-st]");
    if (s) { closeModal(); onPick(list[Number(s.dataset.st)]); }
  };
  search("hi");
}

/* ----------------------------- Hẹn giờ gửi ----------------------------- */
const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function schedule({ key, group, name, text = "", platform = "zalo", onDone }) {
  const tomorrow8 = new Date(); tomorrow8.setDate(tomorrow8.getDate() + 1); tomorrow8.setHours(8, 0, 0, 0);
  const m = dialog(`Hẹn giờ gửi tới ${esc(name || "")}`, `<textarea id="sc-t" rows="4" placeholder="Nội dung tin nhắn">${esc(text)}</textarea>
    <div class="zd-row"><input id="sc-at" type="datetime-local" value="${localInput(new Date(Date.now() + 3600_000))}">
    <button type="button" class="sm ghost" data-add="30">+30 phút</button><button type="button" class="sm ghost" data-add="120">+2 giờ</button><button type="button" class="sm ghost" data-at="${tomorrow8.toISOString()}">8h sáng mai</button></div>
    <p class="muted">${platform === "facebook" ? "App phải đang mở vào giờ hẹn. Page chỉ gửi được trong 24 giờ kể từ tin cuối của khách (quy định của Facebook)." : "App phải đang mở và Zalo đang kết nối vào giờ hẹn."} Xem / huỷ ở khung Thông tin hội thoại.</p>`, { foot: `<button type="button" data-close>Huỷ</button><button type="button" class="primary" id="sc-ok">${ico("clock")} Hẹn giờ</button>` });
  m.onclick = (e) => {
    const a = e.target.closest("[data-add]"), b = e.target.closest("[data-at]");
    if (a) m.querySelector("#sc-at").value = localInput(new Date(Date.now() + Number(a.dataset.add) * 60000));
    if (b) m.querySelector("#sc-at").value = localInput(new Date(b.dataset.at));
  };
  m.querySelector("#sc-ok").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const at = new Date(m.querySelector("#sc-at").value).toISOString();
      await api("POST", "/api/zcrm/scheduled", { key, group, name, platform, text: m.querySelector("#sc-t").value, at });
      toast(`Đã hẹn gửi lúc ${new Date(at).toLocaleString("vi-VN")}`, "ok");
      closeModal(); onDone?.();
    } catch (err) { toast(err.message, "bad"); e.target.disabled = false; }
  };
  m.querySelector("#sc-t").focus();
}

/* ----------------------------- Mã QR ----------------------------- */
export async function qr({ accountId, key, group, onSent }) {
  const m = dialog("Mã QR kết bạn", `<div class="zd-qr" id="qr-box"><p class="muted">Đang lấy mã QR…</p></div>`, { foot: `<button type="button" data-close>Đóng</button><button type="button" class="primary" id="qr-send" disabled>${ico("send")} Gửi vào cuộc trò chuyện</button>` });
  try {
    const r = await api("GET", `/api/zcrm/qr/${encodeURIComponent(accountId)}`);
    m.querySelector("#qr-box").innerHTML = `<img src="${esc(r.url)}" alt="Mã QR kết bạn" referrerpolicy="no-referrer"><p class="muted">Khách quét mã này bằng Zalo để kết bạn với tài khoản.</p>`;
    m.querySelector("#qr-send").disabled = false;
  } catch (err) { m.querySelector("#qr-box").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  m.querySelector("#qr-send").onclick = async (e) => {
    e.target.disabled = true;
    try { await api("POST", "/api/zcrm/qr-send", { key, group }); toast("Đã gửi mã QR", "ok"); closeModal(); onSent?.(); }
    catch (err) { toast(err.message, "bad"); e.target.disabled = false; }
  };
}

/* ----------------------------- Xem tất cả ảnh ----------------------------- */
const mediaTile = (p) => p.type === "photo"
  ? `<a class="zd-img" href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.thumb || p.url)}" alt="" referrerpolicy="no-referrer" loading="lazy"></a>`
  : `<a class="zd-img zd-vid" href="${esc(p.url)}" target="_blank" rel="noopener">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}${ico("play")}</a>`;
/** Kho ảnh / video. onMore() → { photos, more, note }: tải thêm ảnh cũ từ Zalo rồi vẽ lại. */
export function mediaAll(photos, name, { onMore } = {}) {
  const grid = (list) => list.length ? list.map(mediaTile).join("") : `<p class="muted">Chưa có ảnh / video trong app.</p>`;
  const m = dialog(`Ảnh / Video · ${esc(name || "")}`, `<p class="muted" id="ma-count">${photos.length} ảnh / video</p><div class="zd-lib" id="ma-grid">${grid(photos)}</div><p class="muted" id="ma-note"></p>`,
    { cls: "zd-wide", foot: onMore ? `<button type="button" data-close>Đóng</button><button type="button" class="primary" id="ma-more">${ico("download")} Tải thêm ảnh cũ</button>` : "" });
  const btn = m.querySelector("#ma-more");
  if (!btn) return;
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = "Đang tải…";
    try {
      const r = await onMore();
      m.querySelector("#ma-grid").innerHTML = grid(r.photos);
      m.querySelector("#ma-count").textContent = `${r.photos.length} ảnh / video`;
      m.querySelector("#ma-note").textContent = r.note || "";
      if (!r.more) { btn.remove(); return; }
    } catch (err) { toast(err.message, "bad"); }
    btn.disabled = false; btn.innerHTML = `${ico("download")} Tải thêm ảnh cũ`;
  };
}

/* ----------------------------- Gắn thẻ cho một liên hệ ----------------------------- */
export async function assignTags({ key, name, onDone }) {
  const [tags, extra] = await Promise.all([store.tags({ fresh: true }), api("GET", `/api/zcrm/thread?key=${encodeURIComponent(key)}`)]);
  const on = new Set(extra.tags || []);
  const m = dialog(`Gắn thẻ · ${esc(name || "")}`, tags.length ? `<div class="zd-tagpick">${tags.map((t) => `<button type="button" data-no-i18n class="zc-tbt ${on.has(t.id) ? "on" : ""}" style="--tg:${esc(t.color)}" data-t="${esc(t.id)}">${t.kind === "chi-dinh" ? "* " : ""}${esc(t.name)}</button>`).join("")}</div>` : `<p class="muted">Chưa có thẻ — tạo ở Quản lý Zalo → Quản lý thẻ.</p>`, { foot: `<button type="button" class="primary" data-close>Xong</button>` });
  m.onclick = async (e) => {
    const b = e.target.closest("[data-t]");
    if (!b) return;
    try { const r = await api("POST", "/api/zcrm/thread-tag", { key, tagId: b.dataset.t }); b.classList.toggle("on", r.tags.includes(b.dataset.t)); onDone?.(r.tags); }
    catch (err) { toast(err.message, "bad"); }
  };
}
