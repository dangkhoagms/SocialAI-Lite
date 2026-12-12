/* Fanpage qua Graph API: kết nối nhiều Page, lịch đăng (AI soạn → duyệt → đăng), hộp thư Page,
   số liệu + gợi ý, và nháp/nhắc giờ cho nick cá nhân. Backend: src/fbgraph.js. */
const { $, api, esc, toast } = window.__app;

let sub = "connect";
// Mục đã bỏ khỏi menu (Kho truyện video, Truyện dài kỳ, Nick cá nhân): link cũ mở về Kết nối.
const HIDDEN_SUBS = new Set(["bank", "story", "personal"]);
let S = null;
let insPage = "";
const TZ = "Asia/Ho_Chi_Minh";
const t = (x) => (x ? new Date(x).toLocaleString("vi-VN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "—");
const localInput = (iso) => { if (!iso) return ""; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromInput = (v) => (v ? new Date(v).toISOString() : null);
const ST = { draft: "Nháp", review: "Chờ duyệt", approved: "Đã duyệt, chờ giờ", publishing: "Đang đăng", scheduled: "Facebook đã hẹn giờ", published: "Đã đăng", partial: "Đăng một phần", failed: "Lỗi" };
const DAYS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const pageName = (pid) => (S.allPages || S.pages).find((p) => p.id === pid)?.name || pid;
const pagePicker = (name, sel = []) => S.pages.filter((p) => p.enabled).map((p) => `<label class="fg-chk"><input type="checkbox" name="${name}" value="${p.id}" ${sel.includes(p.id) ? "checked" : ""}> ${esc(p.name)}</label>`).join("") || `<span class="muted">Chưa có Page nào — kết nối ở tab Kết nối.</span>`;
const picked = (root, name) => [...root.querySelectorAll(`input[name="${name}"]:checked`)].map((x) => x.value);

/* --------------------------------- Kết nối --------------------------------- */
function viewConnect() {
  const a = S.app;
  return `
  <section class="card za-card"><h3>1. Meta App của bạn</h3>
    <ol class="muted">
      <li>Vào <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> → Tạo ứng dụng → loại <b>Doanh nghiệp</b>, thêm sản phẩm <b>Đăng nhập bằng Facebook</b>.</li>
      <li>Chép <b>App ID</b> và <b>App Secret</b> (Cài đặt ứng dụng → Thông tin cơ bản) vào đây.</li>
      <li>Ở chế độ Development, địa chỉ chuyển hướng <code>${esc(S.redirectUri)}</code> được Facebook cho phép sẵn. Nếu app đã Live, thêm địa chỉ này vào <i>URI chuyển hướng OAuth hợp lệ</i>.</li>
    </ol>
    <div class="row">
      <label class="field"><span>App ID</span><input id="fg-appid" value="${esc(a.appId)}" inputmode="numeric" autocomplete="off"></label>
      <label class="field" style="flex:1"><span>App Secret</span><input id="fg-secret" value="${esc(a.appSecret)}" autocomplete="off" spellcheck="false" placeholder="32 ký tự"></label>
    </div>
    <button class="primary" data-fg="save-app">Lưu</button>
  </section>
  <section class="card za-card"><h3>2. Kết nối tài khoản quản trị Page</h3>
    <p class="muted">Đăng nhập Facebook bằng tài khoản đang quản trị các Fanpage, chọn các Page muốn cho app dùng. Một tài khoản quản trị là lấy được hết Page của nó. Có thể kết nối thêm tài khoản quản trị khác.</p>
    <button class="primary" data-fg="oauth" ${a.configured ? "" : "disabled"}>Đăng nhập Facebook &amp; chọn Page</button>
    <details style="margin-top:10px"><summary>Hoặc dán User Access Token</summary>
      <p class="hint">Lấy ở <a href="https://developers.facebook.com/tools/explorer" target="_blank" rel="noopener">Graph API Explorer</a> (chọn app của bạn, tick các quyền: ${S.scopes.map((s) => `<code>${s}</code>`).join(" ")}). Có App Secret thì app tự đổi sang token 60 ngày; Page token lấy từ đó không hết hạn.</p>
      <div class="row"><input id="fg-token" style="flex:1" placeholder="EAA…" autocomplete="off" spellcheck="false"><button data-fg="token">Kết nối</button></div>
    </details>
    ${S.connections.length ? `<ul class="tg-accs">${S.connections.map((c) => `<li><b>${esc(c.name)}</b>
      <span class="pill ${c.error ? "bad" : "ok"}">${c.error ? "lỗi" : "đã kết nối"}</span>
      <span class="muted">token tới ${c.expiresAt ? t(c.expiresAt) : "không hết hạn"} · đồng bộ ${t(c.syncedAt)}</span>
      <button class="sm" data-fg="sync" data-id="${c.id}">Lấy lại danh sách Page</button>
      <button class="sm ghost" data-fg="del-conn" data-id="${c.id}" data-label="${esc(c.name)}">Gỡ</button>
      ${c.error ? `<div class="err">${esc(c.error)}</div>` : ""}</li>`).join("")}</ul>` : ""}
  </section>
  <section class="card za-card"><h3>3. Fanpage (${S.pages.length})</h3>
    ${S.pages.length ? `<div class="fg-pages">${S.pages.map((p) => `<div class="fg-page ${p.enabled ? "" : "off"}">
      ${p.picture ? `<img src="${esc(p.picture)}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer">` : `<div class="fg-ph">${esc((p.name || "?")[0])}</div>`}
      <div class="fg-pinfo"><a href="${esc(p.link)}" target="_blank" rel="noopener"><b>${esc(p.name)}</b></a>
        <div class="muted">${esc(p.category || "")}${p.fanCount != null ? ` · ${Number(p.fanCount).toLocaleString("vi-VN")} theo dõi` : ""} · quét hộp thư ${t(p.poll.lastAt)}</div>
        ${p.error || p.poll.error ? `<div class="err">${esc(p.error || p.poll.error)}</div>` : ""}</div>
      <label class="fg-chk"><input type="checkbox" data-fg="toggle" data-id="${p.id}" ${p.enabled ? "checked" : ""}> Dùng</label>
      <button class="sm ghost" data-fg="check" data-id="${p.id}">Kiểm tra</button>
    </div>`).join("")}</div>` : `<div class="empty">Chưa có Page. Kết nối ở bước 2.</div>`}
  </section>`;
}

/* -------------------------------- Lịch đăng -------------------------------- */
let editing = null; // post đang sửa
function postForm(p = {}) {
  return `<section class="card za-card" id="fg-compose"><h3>${p.id ? "Sửa bài" : "Soạn bài"}</h3>
    <div class="row"><input id="fg-topic" style="flex:1" placeholder="Chủ đề để AI viết, vd: giới thiệu mẫu áo mới, ưu đãi cuối tuần…" value="${esc(p.topic || "")}"><button data-fg="ai-write"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI viết</button></div>
    <label class="field"><span>Nội dung</span><textarea id="fg-text" rows="7">${esc(p.text || "")}</textarea></label>
    <div class="row">
      <label class="field" style="flex:1"><span>Link (tuỳ chọn, chỉ dùng khi không có ảnh)</span><input id="fg-link" value="${esc(p.link || "")}" placeholder="https://"></label>
      <label class="field"><span>Kiểu</span><select id="fg-format"><option value="post" ${p.format !== "reel" ? "selected" : ""}>Bài viết</option><option value="reel" ${p.format === "reel" ? "selected" : ""}>Reels</option></select></label>
    </div>
    <div class="field"><span>Ảnh / video</span>
      <div class="fg-media" id="fg-media">${(p.media || []).map((m, i) => `<span class="pill">${m.type === "video" ? "🎬" : "🖼"} ${esc(m.url.split("/").pop())} <a href="#" data-fg="rm-media" data-i="${i}">×</a></span>`).join("")}</div>
      <input type="file" id="fg-file" accept="image/png,image/jpeg,image/webp,video/mp4" multiple>
      <span class="hint">Tối đa 10 ảnh, hoặc 1 video MP4 (≤45MB). Reels cần 1 video dọc.</span></div>
    <label class="field"><span>Bình luận đầu tiên bằng Page (tuỳ chọn)</span><input id="fg-first" value="${esc(p.firstComment || "")}"></label>
    <div class="field"><span>Đăng lên Page</span><div class="fg-picks">${pagePicker("fg-pg", p.pageIds || [])}</div></div>
    <label class="field"><span>Giờ đăng (để trống = đăng ngay khi duyệt)</span><input type="datetime-local" id="fg-when" value="${localInput(p.scheduledAt)}"></label>
    <p class="hint">Hẹn từ 11 phút tới 29 ngày: app giao cho Facebook tự đăng, tắt máy vẫn đăng. Gần hơn thì app đăng khi tới giờ (app phải đang chạy).</p>
    <div class="row"><button class="primary" data-fg="save-approve">Duyệt &amp; lên lịch</button><button data-fg="save-draft">Lưu nháp chờ duyệt</button>${p.id ? `<button class="ghost" data-fg="cancel-edit">Huỷ sửa</button>` : ""}</div>
  </section>`;
}
let media = [];
/* Lịch đăng dạng lịch tháng (mặc định) hoặc danh sách. Ngày giờ theo giờ Việt Nam. */
let calView = "cal";
let calMonth = null; // { y, m } (m: 0–11)
let calPick = "";
const dayKey = (x) => new Date(x).toLocaleDateString("en-CA", { timeZone: TZ });
const postWhen = (p) => p.scheduledAt || p.publishedAt || p.createdAt;
const hm = (x) => new Date(x).toLocaleTimeString("vi-VN", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const MONTHS = ["Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6", "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12"];
function calendar(posts) {
  if (!calMonth) { const [y, m] = dayKey(Date.now()).split("-").map(Number); calMonth = { y, m: m - 1 }; }
  const { y, m } = calMonth;
  const today = dayKey(Date.now());
  const byDay = {};
  for (const p of posts) { const w = postWhen(p); if (w) (byDay[dayKey(w)] ||= []).push(p); }
  for (const k in byDay) byDay[k].sort((a, b) => Date.parse(postWhen(a)) - Date.parse(postWhen(b)));
  const first = new Date(Date.UTC(y, m, 1));
  const lead = (first.getUTCDay() + 6) % 7; // tuần bắt đầu từ Thứ 2
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cells = Math.ceil((lead + days) / 7) * 7;
  const inMonth = posts.filter((p) => { const w = postWhen(p); return w && dayKey(w).startsWith(`${y}-${String(m + 1).padStart(2, "0")}`); }).length;
  let html = "";
  for (let i = 0; i < cells; i++) {
    const d = new Date(Date.UTC(y, m, 1 - lead + i));
    const key = d.toISOString().slice(0, 10);
    const list = byDay[key] || [];
    const out = d.getUTCMonth() !== m;
    const past = key < today;
    html += `<div class="fg-cal-day${out ? " out" : ""}${key === today ? " today" : ""}${past ? " past" : ""}" ${past ? "" : `data-fg="cal-day" data-day="${key}" title="Bấm chỗ trống để soạn bài cho ngày này"`}>
      <span class="fg-cal-n">${d.getUTCDate()}</span>
      ${list.slice(0, 4).map((p) => `<button type="button" class="fg-cal-ev s-${p.status}${calPick === p.id ? " on" : ""}" data-fg="cal-pick" data-id="${p.id}" title="${esc(ST[p.status] || p.status)} · ${esc(String(p.text || p.topic || "").slice(0, 120))}"><b>${p.scheduledAt ? hm(p.scheduledAt) : "—"}</b> ${p.format === "reel" ? "🎬 " : ""}${esc(String(p.text || p.topic || "").slice(0, 40))}</button>`).join("")}
      ${list.length > 4 ? `<button type="button" class="fg-cal-more" data-fg="cal-pick" data-id="${list[4].id}">+${list.length - 4} bài</button>` : ""}
    </div>`;
  }
  return `<div class="fg-cal-bar"><button class="sm" data-fg="cal-prev" aria-label="Tháng trước">‹</button><b>${MONTHS[m]}, ${y}</b><button class="sm" data-fg="cal-next" aria-label="Tháng sau">›</button><button class="sm ghost" data-fg="cal-today">Hôm nay</button><span class="muted">${inMonth} bài trong tháng</span>
    <span class="fg-cal-legend"><i class="s-review"></i>Chờ duyệt <i class="s-approved"></i>Chờ giờ <i class="s-scheduled"></i>Đã hẹn <i class="s-published"></i>Đã đăng <i class="s-failed"></i>Lỗi</span></div>
    <div class="fg-cal">${DAYS.slice(1).concat(DAYS[0]).map((d) => `<div class="fg-cal-h">${d}</div>`).join("")}${html}</div>`;
}

function viewSchedule() {
  const row = (p) => `<li class="fg-post s-${p.status}">
    <div><span class="pill ${p.status === "published" || p.status === "scheduled" ? "ok" : p.status === "failed" || p.status === "partial" ? "bad" : p.status === "review" ? "info" : ""}">${ST[p.status] || p.status}</span>
      <b>${t(p.scheduledAt) === "—" ? "Đăng ngay" : t(p.scheduledAt)}</b> · ${p.pageIds.map((x) => esc(pageName(x))).join(", ")}${p.format === "reel" ? " · Reels" : ""}${p.media?.length ? ` · ${p.media.length} tệp` : ""}</div>
    ${p.risks?.length ? `<div class="err">⚠️ Cần xem lại câu chữ: ${p.risks.map(esc).join(", ")}</div>` : ""}
    <div class="fg-ptext">${esc(String(p.text || "").slice(0, 280))}</div>
    ${Object.entries(p.results || {}).filter(([, r]) => r.url || r.error).map(([pid, r]) => `<div class="muted">${esc(pageName(pid))}: ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">mở bài</a>` : ""} ${r.error ? `<span class="err">${esc(r.error)}</span>` : ""}</div>`).join("")}
    <div class="row">
      ${["draft", "review", "failed"].includes(p.status) ? `<button class="sm primary" data-fg="approve" data-id="${p.id}">Duyệt</button>` : ""}
      ${["draft", "review", "approved", "failed"].includes(p.status) ? `<button class="sm" data-fg="edit" data-id="${p.id}">Sửa</button>` : ""}
      ${["draft", "review", "approved", "failed"].includes(p.status) && (p.needsVideo || p.hookVideo) && S.pages.find((x) => x.id === p.pageIds[0])?.brain?.hookVideo ? `<button class="sm" data-fg="hk-post" data-id="${p.id}">${p.hookVideo ? "Dựng lại video hook" : "Làm video hook"}</button>` : ""}
      ${p.format === "reel" && p.media?.[0]?.type === "video" ? `<a class="sm" href="${esc(p.media[0].url)}" target="_blank" rel="noopener">xem video</a>` : ""}
      ${["failed", "partial"].includes(p.status) ? `<button class="sm" data-fg="retry" data-id="${p.id}">Đăng lại phần lỗi</button>` : ""}
      <button class="sm ghost" data-fg="del-post" data-id="${p.id}">${p.status === "scheduled" ? "Huỷ hẹn & xoá" : "Xoá"}</button>
    </div></li>`;
  const rows = S.posts.map(row).join("");
  const picked1 = calPick && S.posts.find((p) => p.id === calPick);
  const pickDay = picked1 && postWhen(picked1) ? dayKey(postWhen(picked1)) : "";
  const dayPosts = pickDay ? S.posts.filter((p) => postWhen(p) && dayKey(postWhen(p)) === pickDay).sort((a, b) => Date.parse(postWhen(a)) - Date.parse(postWhen(b))) : [];
  const toggle = `<span class="fg-cal-switch" role="group" aria-label="Kiểu xem"><button class="sm${calView === "cal" ? " on" : ""}" data-fg="cal-view" data-v="cal">Lịch</button><button class="sm${calView === "list" ? " on" : ""}" data-fg="cal-view" data-v="list">Danh sách</button></span>`;
  const postsCard = calView === "cal"
    ? `<section class="card za-card"><h3>Bài viết (${S.posts.length}) ${toggle}</h3>${calendar(S.posts)}
        ${dayPosts.length ? `<h4 class="fg-cal-dayh">Ngày ${pickDay.split("-").reverse().join("/")} · ${dayPosts.length} bài</h4><ul class="fg-posts">${dayPosts.map(row).join("")}</ul>` : `<p class="muted">Bấm một bài trên lịch để xem, sửa, duyệt. Bấm chỗ trống của một ngày để soạn bài cho ngày đó.</p>`}</section>`
    : `<section class="card za-card"><h3>Bài viết (${S.posts.length}) ${toggle}</h3>${rows ? `<ul class="fg-posts">${rows}</ul>` : `<div class="empty">Chưa có bài.</div>`}</section>`;
  return `${postsCard}
  ${postForm(editing || {})}
  <section class="card za-card"><h3>Lịch nội dung tự động</h3>
    <p class="muted">AI soạn sẵn bài theo danh sách chủ đề và khung giờ, trước ${"1–7"} ngày. Bài vào <b>Chờ duyệt</b>, bạn duyệt mới đăng.</p>
    ${S.plans.map((pl) => `<div class="fg-plan"><b>${esc(pl.name)}</b> <span class="muted">${pl.times.join(", ")} · ${pl.weekdays.map((d) => DAYS[d]).join(" ")} · ${pl.pageIds.map((x) => esc(pageName(x))).join(", ")} · ${pl.topics.length} chủ đề</span>
      ${pl.error ? `<div class="err">${esc(pl.error)}</div>` : ""} <button class="sm ghost" data-fg="del-plan" data-id="${pl.id}">Xoá</button></div>`).join("")}
    <details><summary>Thêm lịch nội dung</summary>
      <label class="field"><span>Chủ đề (mỗi dòng một chủ đề, AI xoay vòng)</span><textarea id="pl-topics" rows="4" placeholder="Mẹo phối đồ mùa đông&#10;Feedback khách hàng&#10;Giới thiệu sản phẩm bán chạy"></textarea></label>
      <div class="row"><label class="field"><span>Giờ đăng</span><input id="pl-times" value="09:00, 20:00"></label>
        <label class="field"><span>Soạn trước (ngày)</span><input id="pl-ahead" type="number" min="1" max="7" value="2"></label></div>
      <div class="field"><span>Thứ</span><div class="fg-picks">${DAYS.map((d, i) => `<label class="fg-chk"><input type="checkbox" name="pl-wd" value="${i}" checked> ${d}</label>`).join("")}</div></div>
      <div class="field"><span>Page</span><div class="fg-picks">${pagePicker("pl-pg")}</div></div>
      <label class="field"><span>Yêu cầu thêm cho AI (tuỳ chọn)</span><input id="pl-extra" placeholder="vd: luôn kèm hotline, không dùng emoji"></label>
      <button class="primary" data-fg="save-plan">Lưu lịch</button>
    </details>
  </section>
`;
}

/* ------------------------------- Hộp thư Page ------------------------------- */
function viewInbox() {
  const sale = document.body.dataset.edition === "sale";
  return `<section class="card za-card"><h3>${sale ? "Hộp thư từng Page" : "AI trả lời cho từng Page"}</h3>
    <p class="muted">Bình luận và tin nhắn Messenger của Page về mục <a href="#" data-goto="inbox">Tin nhắn</a> / <b>Bình luận</b>. App quét mỗi khoảng 3 phút. ${sale ? "Bạn tự trả lời khách." : "Nháp AI hiện ở <b>Chờ duyệt</b>."} Messenger chỉ trả lời được trong 24 giờ kể từ tin cuối của khách (quy định của Facebook).</p>
    ${S.pages.filter((p) => p.enabled).map((p) => `<div class="fg-mode"><b>${esc(p.name)}</b>
      ${document.body.dataset.edition === "sale" ? "" : `<select data-fg="mode" data-id="${p.id}">${S.modes.map((m) => `<option value="${m.id}" ${p.mode === m.id ? "selected" : ""}>${m.label}</option>`).join("")}</select>`}
      <button class="sm ghost" data-fg="poll" data-id="${p.id}">Quét ngay</button>
      <input data-fg="voice" data-id="${p.id}" value="${esc(p.voice)}" placeholder="Giọng văn của Page, vd: xưng shop, gọi khách là bạn, thân thiện" style="flex:1 1 100%">
    </div>`).join("") || `<div class="empty">Chưa có Page đang dùng.</div>`}
    ${sale ? "" : `<p class="hint"><b>Tự trả lời câu hỏi thường gặp</b>: tin khớp từ khoá thì gửi ngay câu trả lời mẫu bên dưới, tin khác để AI soạn nháp. <b>AI tự trả lời</b>: gửi luôn không chờ duyệt (tối đa ${30} lượt/giờ/Page).</p>`}
  </section>
  ${sale ? "" : `<section class="card za-card"><h3>Câu hỏi thường gặp</h3>
    <div id="fg-faq">${(S.faq.length ? S.faq : [{ keywords: [], answer: "" }]).map(faqRow).join("")}</div>
    <div class="row"><button class="sm" data-fg="faq-add">+ Thêm câu</button><button class="primary" data-fg="faq-save">Lưu</button></div>
  </section>`}`;
}
const faqRow = (f) => `<div class="fg-faq"><input class="fq-k" value="${esc((f.keywords || []).join(", "))}" placeholder="Từ khoá, cách nhau dấu phẩy: giá, bao nhiêu, ship"><textarea class="fq-a" rows="2" placeholder="Câu trả lời">${esc(f.answer || "")}</textarea><a href="#" data-fg="faq-rm">Xoá</a></div>`;

/* --------------------------------- Số liệu --------------------------------- */
/* Bảng tổng hợp mọi Page: hôm qua / 7 ngày — theo dõi mới, lượt xem, tương tác. */
let ovRange = "1";
let ovTimer = null;
const vnDay = (offset = 0) => new Date(Date.now() - offset * 864e5).toLocaleDateString("en-CA", { timeZone: TZ });
const ddmm = (d) => d.slice(8, 10) + "/" + d.slice(5, 7);
const num = (n) => (n == null ? "—" : Number(n).toLocaleString("vi-VN"));
function sumDays(daily, days, k) {
  let tot = 0, has = false;
  for (const d of days) { const v = daily[d]?.[k]; if (v != null) { tot += v; has = true; } }
  return has ? tot : null;
}
const viewCls = (v) => (v == null ? "na" : v >= 2000 ? "hi" : v >= 100 ? "" : v >= 30 ? "lo" : "bad");
async function viewOverview() {
  const ov = await api("GET", "/api/fbgraph/insights-overview").catch(() => null);
  if (!ov) return "";
  clearTimeout(ovTimer);
  if (ov.refreshing) ovTimer = setTimeout(() => { if (sub === "insights" && document.querySelector('.tab[data-tab="fbgraph"].active')) render(); }, 5000);
  const y = vnDay(1), week = Array.from({ length: 7 }, (_, i) => vnDay(7 - i)), days = ovRange === "7" ? week : [y];
  const rows = ov.pages.map((p) => ({ ...p, f: sumDays(p.daily, days, "follows"), v: sumDays(p.daily, days, "views"), e: sumDays(p.daily, days, "engagements") }))
    .sort((a, b) => (b.v ?? -1) - (a.v ?? -1) || (b.followers || 0) - (a.followers || 0));
  const tot = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const followers = ov.pages.reduce((a, p) => a + (Number(p.followers) || 0), 0);
  const missing = rows.filter((r) => r.v == null).length;
  return `<section class="card za-card fg-ov">
    <div class="fg-ov-h"><span class="fg-ov-ic" aria-hidden="true">📊</span><div><h3>Chỉ số các Fanpage</h3><div class="muted">Chốt ngày ${ddmm(y)} · ${ov.pages.length} Page đang dùng${missing ? ` · ${missing} Page chưa có số liệu ngày này` : ""}</div></div>
      <span class="fg-ov-pill">${num(followers)} người theo dõi</span></div>
    <div class="fg-ov-tabs" role="tablist"><button role="tab" class="${ovRange === "1" ? "on" : ""}" data-fg="ov-range" data-v="1">Hôm qua (${ddmm(y)})</button><button role="tab" class="${ovRange === "7" ? "on" : ""}" data-fg="ov-range" data-v="7">7 ngày (${ddmm(week[0]).slice(0, 2)}–${ddmm(y)})</button></div>
    <div class="fg-ov-kpis">
      <div><span>Theo dõi mới</span><b class="g">+${num(tot("f"))}</b></div>
      <div><span>Lượt xem</span><b class="b">${num(tot("v"))}</b></div>
      <div><span>Tương tác</span><b>${num(tot("e"))}</b></div>
    </div>
    <table class="fg-ov-tbl"><thead><tr><th>Fanpage</th><th>+Theo dõi</th><th>Lượt xem</th><th>Tương tác</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td><b>${esc(r.name)}</b><div class="muted">${num(r.followers)} người theo dõi${r.at ? "" : " · chưa lấy số liệu"}</div></td>
        <td><span class="fg-ov-f ${r.f > 0 ? "up" : ""}">${r.f == null ? "—" : `+${num(r.f)}`}</span></td>
        <td class="fg-ov-v ${viewCls(r.v)}">${num(r.v)}</td><td>${num(r.e)}</td></tr>`).join("")}
    </tbody></table>
    <div class="row fg-ov-foot"><button class="sm" data-fg="ov-refresh" ${ov.refreshing ? "disabled" : ""}>${ov.refreshing ? "Đang cập nhật…" : "Cập nhật số liệu tất cả Page"}</button>
      <span class="muted">${ov.refreshDone ? `Lần cập nhật gần nhất ${t(ov.refreshDone.at)}${ov.refreshDone.fail ? `, ${ov.refreshDone.fail} Page lỗi` : ""}. ` : ""}Lượt xem = số lần nội dung của Page được xem (Meta đã bỏ chỉ số "người tiếp cận"). Bộ não tự cập nhật mỗi ngày cho Page đang bật.</span></div>
  </section>`;
}

async function viewInsights() { return (await viewOverview()) + (await viewInsightsPage()); }
async function viewInsightsPage() {
  const pages = S.pages.filter((p) => p.enabled);
  if (!pages.length) return `<div class="empty">Chưa có Page.</div>`;
  insPage ||= pages[0].id;
  let ins = await api("GET", `/api/fbgraph/pages/${insPage}/insights`).catch(() => null);
  if (!ins?.hours) ins = null;
  const sel = `<div class="row"><select data-fg="ins-page">${pages.map((p) => `<option value="${p.id}" ${p.id === insPage ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <button data-fg="ins-refresh">Cập nhật số liệu</button><button data-fg="ins-suggest"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI gợi ý bài tiếp</button>
    ${ins?.at ? `<span class="muted">cập nhật ${t(ins.at)}</span>` : ""}</div>`;
  if (!ins) return `${sel}<div class="empty">Bấm "Cập nhật số liệu" để lấy dữ liệu 28 ngày gần nhất.</div>`;
  const max = Math.max(1, ...ins.hours.map((h) => h.avg));
  const metrics = Object.values(ins.metrics || {});
  return `${sel}
  ${metrics.length ? `<div class="fg-kpis">${metrics.map((m) => `<div class="card fg-kpi"><div class="muted">${esc(m.label)} · 28 ngày</div><b>${Number(m.total).toLocaleString("vi-VN")}</b></div>`).join("")}</div>` : ""}
  ${ins.errors?.length ? `<details class="muted"><summary>${ins.errors.length} chỉ số Facebook không trả về</summary>${ins.errors.map((e) => `<div>${esc(e)}</div>`).join("")}</details>` : ""}
  <section class="card za-card"><h3>Giờ đăng hiệu quả <span class="muted">· điểm tương tác trung bình theo giờ đăng (giờ VN), ${ins.posts.length} bài gần nhất</span></h3>
    <div class="fg-hours" role="img" aria-label="Điểm tương tác theo giờ">${ins.hours.map((h) => `<div class="fg-hbar ${ins.topHours.includes(h.hour) ? "top" : ""}" title="${h.hour}h: ${h.posts} bài, TB ${h.avg} điểm"><i style="height:${Math.round((h.avg / max) * 100)}%"></i><span>${h.hour}</span></div>`).join("")}</div>
    <p>${ins.topHours.length ? `Nên đăng lúc <b>${ins.topHours.map((h) => `${h}h`).join(", ")}</b>.` : "Chưa đủ bài để tính giờ hiệu quả."} Ngày tốt nhất: <b>${ins.days.filter((d) => d.posts).sort((a, b) => b.avg - a.avg).slice(0, 2).map((d) => DAYS[d.day]).join(", ") || "—"}</b>. <span class="muted">Điểm = cảm xúc + 2×bình luận + 3×chia sẻ.</span></p>
  </section>
  ${ins.suggestions?.length ? `<section class="card za-card"><h3>AI gợi ý bài tiếp theo</h3>${ins.insight ? `<p>${esc(ins.insight)}</p>` : ""}
    <ul class="fg-ideas">${ins.suggestions.map((s) => `<li><b>${esc(s.title)}</b> <span class="pill">${s.format === "reel" ? "Reels" : "Bài viết"} · ${s.hour}h</span><div>${esc(s.idea)}</div>
      ${s.draftId ? `<span class="muted">Đã tạo nháp</span>` : `<button class="sm" data-fg="idea" data-id="${s.id}">Tạo nháp chờ duyệt</button>`}</li>`).join("")}</ul></section>` : ""}
  <section class="card za-card"><h3>Bài nổi bật</h3><ul class="fg-posts">${[...ins.posts].sort((a, b) => b.score - a.score).slice(0, 10).map((p) => `<li>
    <div><b>${p.score} điểm</b> <span class="muted">${p.reactions} cảm xúc · ${p.comments} bình luận · ${p.shares} chia sẻ${p.reach != null ? ` · tiếp cận ${Number(p.reach).toLocaleString("vi-VN")}` : ""} · ${t(p.at)}</span> <a href="${esc(p.url)}" target="_blank" rel="noopener">mở</a></div>
    <div class="fg-ptext">${esc(p.message.slice(0, 200))}</div></li>`).join("") || `<div class="empty">Chưa có bài.</div>`}</ul></section>`;
}

/* ------------------------------- Não tự động ------------------------------- */
function viewBrain() {
  const pages = S.pages.filter((p) => p.enabled);
  if (!pages.length) return `<div class="empty">Chưa có Page đang dùng. Bật Page ở tab Kết nối.</div>`;
  return `<p class="muted">Mỗi Page có một bộ não chạy mỗi giờ: cập nhật số liệu mỗi ngày, viết đề xuất tăng tương tác mỗi tuần, luôn giữ đủ số bài cho 7 ngày tới (AI chọn chủ đề theo bài tốt nhất và trụ cột nội dung, đặt vào giờ đăng hiệu quả), trả lời khách theo chế độ ở <a href="#" data-fg-sub="inbox">Hộp thư Page</a> và tuỳ chọn ẩn bình luận spam. Mặc định bài vào <b>Chờ duyệt</b>.</p>
  ${pages.map((p) => { const b = p.brain; const md = S.modes.find((m) => m.id === p.mode)?.label || p.mode; return `<section class="card za-card fg-brain ${b.enabled ? "on" : ""}">
    <div class="fg-brain-h"><b>${esc(p.name)}</b>
      <label class="fg-chk fg-switch"><input type="checkbox" data-fg="br" data-id="${p.id}" name="enabled" ${b.enabled ? "checked" : ""}> ${b.enabled ? "Đang chạy" : "Đang tắt"}</label>
      <span class="muted">${b.upcoming} bài trong 7 ngày tới · lần chạy ${t(b.lastRunAt)}${b.enabled && b.nextAt ? ` · lần tới ${t(b.nextAt)}` : ""}</span>
      <button class="sm" data-fg="br-run" data-id="${p.id}">Chạy ngay</button></div>
    ${viewStrategy(p)}
    ${viewLearn(p)}
    <div class="fg-brain-grid">
      <label class="field"><span>Số bài mỗi tuần</span><input type="number" min="1" max="21" data-fg="br" data-id="${p.id}" name="postsPerWeek" value="${b.postsPerWeek}"></label>
      <label class="field"><span>Tối đa bài/ngày</span><input type="number" min="1" max="3" data-fg="br" data-id="${p.id}" name="maxPerDay" value="${b.maxPerDay}"></label>
      <label class="field"><span>Tỷ lệ Reels (%)</span><input type="number" min="0" max="100" step="10" data-fg="br" data-id="${p.id}" name="reelShare" value="${b.reelShare}"></label>
      <label class="fg-chk"><input type="checkbox" data-fg="br" data-id="${p.id}" name="dailyReel" ${b.dailyReel ? "checked" : ""}> Mỗi ngày 1 Reels</label>
      <div class="field"><span>Trả lời khách</span><div>${esc(md)} · <a href="#" data-fg-sub="inbox">đổi</a></div></div>
      <label class="field"><span>AI viết bài &amp; kịch bản Reels</span><select data-fg="br" data-id="${p.id}" name="ai">${(S.brainAis || [{ id: "", label: "AI chung của app" }]).map((a) => `<option value="${a.id}" ${(b.ai || "") === a.id ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select></label>
      <label class="field"><span>Ngành của Page</span><select data-fg="br" data-id="${p.id}" name="niche">${(S.niches || [{ id: "", label: "Chung (bán hàng)" }]).map((n) => `<option value="${n.id}" ${(b.niche || "") === n.id ? "selected" : ""}>${esc(n.label)}</option>`).join("")}</select></label>
    </div>
    ${b.niche === "finance" ? `<p class="muted">Nuôi Page tài chính: mỗi 4 bài có 3 bài giá trị (cảnh báo lừa đảo, hướng dẫn CIC/giấy tờ/tổng chi phí, tình huống thật &amp; hỏi đáp) và tối đa 1 bài chốt đơn (link ở bình luận ghim). AI không hứa chắc được duyệt, không xin CCCD/OTP; bài có câu chữ rủi ro luôn vào Chờ duyệt, trả lời rủi ro không tự gửi. Lọc spam chỉ ẩn người rao vay nóng, đòi phí trước, link lạ — không ẩn khách hỏi vay.</p>` : ""}
    <label class="field"><span>Góc khác biệt của Page (thứ khiến người xem dừng lại mà ít Page cùng chủ đề có: bối cảnh, nhân vật, cách kể, đồ vật riêng…)</span><textarea rows="2" data-fg="br" data-id="${p.id}" name="edge" placeholder="vd: Mọi video quay ở góc ban công nhỏ có nắng sáng, giọng kể chậm như tâm sự; hoặc: review đồ công nghệ bằng máy đo thật, không nói cảm tính">${esc(b.edge || "")}</textarea></label>
    <label class="field"><span>Trụ cột nội dung (tuỳ chọn, mỗi dòng một ý: sản phẩm chủ lực, ưu đãi, chủ đề nên nói…)</span><textarea rows="3" data-fg="br" data-id="${p.id}" name="pillars" placeholder="Áo len, áo khoác nữ dáng rộng&#10;Mẹo phối đồ công sở&#10;Feedback khách thật, ưu đãi cuối tuần">${esc(b.pillars)}</textarea></label>
    ${viewRef(p)}
    ${viewHook(p)}
    <div class="row">
      <label class="fg-chk"><input type="checkbox" data-fg="br" data-id="${p.id}" name="hideSpam" ${b.hideSpam ? "checked" : ""}> Tự ẩn bình luận spam (${b.niche === "finance" ? "rao vay nóng, đòi phí trước, cờ bạc, link lạ" : "vay tiền, cờ bạc, link lạ"})</label>
      <label class="fg-chk"><input type="checkbox" data-fg="br" data-id="${p.id}" name="autoPublish" ${b.autoPublish ? "checked" : ""}> Tự đăng, không chờ duyệt</label>
    </div>
    ${b.log.length ? `<details ${b.enabled ? "open" : ""}><summary>Nhật ký bộ não (${b.log.length})</summary><ul class="fg-log">${b.log.slice(0, 12).map((l) => `<li><span class="muted">${t(l.at)}</span> ${esc(l.text)}</li>`).join("")}</ul></details>` : ""}
  </section>`; }).join("")}`;
}

/** Giai đoạn Page (đọc từ số liệu) và chiến lược bài não đang theo. */
function viewStrategy(p) {
  const b = p.brain, g = b.strategy;
  if (!g) return "";
  const steps = ["khoi-dong", "xay-nen", "tang-toc", "on-dinh"], names = { "khoi-dong": "Khởi động", "xay-nen": "Xây nền", "tang-toc": "Tăng tốc", "on-dinh": "Ổn định" };
  return `<div class="fg-stage ${b.followStage ? "" : "off"}">
    <div class="fg-stage-top"><span class="muted">Giai đoạn Page</span>
      <ol class="fg-stage-steps">${steps.map((k, i) => `<li class="${k === g.stage ? "on" : steps.indexOf(g.stage) > i ? "done" : ""}">${names[k]}</li>`).join("")}</ol>
      <label class="fg-chk"><input type="checkbox" data-fg="br" data-id="${p.id}" name="followStage" ${b.followStage ? "checked" : ""}> Lên bài theo giai đoạn</label></div>
    <p><b>${esc(g.label)}</b> <span class="muted">(${esc(g.range)})</span> · ${esc(g.goal)}.</p>
    <p class="muted">Số liệu: ${g.reasons.map(esc).join(" · ")}</p>
    <div class="fg-stage-kpis"><span><b>${g.reelShare}%</b> Reels tối thiểu</span><span><b>${g.salesMax}%</b> bài bán hàng tối đa</span>${!b.edge ? `<span><em>Chưa có góc khác biệt</em> · điền ô bên dưới</span>` : ""}<span><b>${g.postsPerWeek}</b> bài/tuần nên đăng${b.postsPerWeek < g.postsPerWeek ? ` <em>(đang cài ${b.postsPerWeek})</em>` : ""}</span></div>
    <details><summary>Chiến lược bài của giai đoạn này</summary>
      <p><b>Tỷ lệ nội dung:</b> ${esc(g.mix)}.</p>
      <ul>${g.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      ${g.signals.length ? `<p><b>Từ số liệu của Page:</b></p><ul>${g.signals.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
      <p class="muted">${b.followStage ? (b.hookVideo ? "Bộ não dùng chiến lược này khi chọn chủ đề; tỷ lệ Reels lấy mức cao hơn giữa ô bên dưới và giai đoạn." : `Bộ não dùng chiến lược này khi chọn chủ đề. Tỷ lệ Reels vẫn theo ô bên dưới vì chưa cài Mẫu video hook (Reels sẽ phải chờ bạn gắn video); giai đoạn này nên đặt ít nhất ${g.reelShare}%.`) : "Đang tắt: bộ não dùng đúng tỷ lệ bạn cài bên dưới."} Số liệu cập nhật mỗi ngày, Page lên giai đoạn mới thì chiến lược tự đổi.</p>
    </details>
  </div>`;
}

/** Sổ tay bài học: bộ não học gì từ kết quả thật (tiếp cận + người theo dõi), bạn xoá được quy tắc sai. */
function viewLearn(p) {
  const pb = p.brain.playbook;
  const CF = { cao: ["ok", "Chắc"], vua: ["", "Khá chắc"], thap: ["muted", "Chưa chắc"] };
  const head = `<div class="row"><b>📒 Đã học được</b><span class="muted">${pb ? `học ${t(pb.at)} · ${pb.eligible} bài đủ số liệu · tự học lại mỗi tuần` : "chưa học lần nào"}</span><button class="sm" data-fg="br-learn" data-id="${p.id}">Học lại ngay</button></div>`;
  if (!pb) return `<div class="fg-learn">${head}<p class="muted">Bộ não lưu số liệu từng bài vào MongoDB mỗi ngày (cả bài bạn tự đăng), chấm theo tiếp cận và người theo dõi so với mức bình thường của Page, rồi rút thành quy tắc ở đây.</p></div>`;
  return `<div class="fg-learn">${head}
    ${pb.error ? `<p class="fg-err">Lần học gần nhất lỗi: ${esc(pb.error)}</p>` : ""}
    ${pb.progress?.text ? `<p><b>Tiến bộ:</b> ${esc(pb.progress.text)}</p>` : ""}
    ${pb.summary ? `<p>${esc(pb.summary)}</p>` : ""}
    ${pb.note ? `<p class="muted">${esc(pb.note)}</p>` : ""}
    ${pb.rules.length ? `<ul class="fg-rules">${pb.rules.map((r) => `<li><span class="pill ${CF[r.confidence]?.[0] || ""}">${CF[r.confidence]?.[1] || ""}</span>${r.source === "doi-thu" ? ` <span class="pill">page tham khảo</span>` : ""} ${esc(r.text)}${r.evidence ? ` <span class="muted">— ${esc(r.evidence)}</span>` : ""} <button class="sm ghost" data-fg="br-rule-del" data-id="${p.id}" data-text="${esc(r.text)}" title="Quy tắc sai: xoá và không học lại">✕</button></li>`).join("")}</ul>` : ""}
    ${p.brain.playbookBlocked ? `<p class="muted">${p.brain.playbookBlocked} quy tắc bạn đã xoá sẽ không được học lại.</p>` : ""}
  </div>`;
}

/** Page tham khảo của bộ não: chọn page tương tự (từ mục Đối thủ), AI rút bài học từ bài nổi bật của họ. */
function viewRef(p) {
  const b = p.brain, rv = S.rivals || [];
  const on = new Set(b.refRivals || []);
  const mdLite = (txt) => esc(txt).split("\n").map((l) => l.startsWith("## ") ? `<b>${l.slice(3)}</b>` : l).join("<br>");
  return `<div class="field fg-ref"><span>Page tham khảo (page tương tự để AI học cách làm bài, tối đa 5)</span>
    ${rv.length ? `<div class="row">${rv.map((r) => `<label class="fg-chk"><input type="checkbox" data-fg="br-ref" data-id="${p.id}" value="${r.id}" ${on.has(r.id) ? "checked" : ""}> ${esc(r.name)}${r.note ? ` <span class="muted">(${esc(r.note)})</span>` : ""}</label>`).join("")}</div>`
      : `<div class="muted">Chưa có page nào. Thêm fanpage tương tự ở <a href="#" data-goto="rivals">Đối thủ &amp; KOL</a> rồi bấm Quét, sau đó quay lại chọn.</div>`}
    ${on.size ? `<div class="row"><button class="sm" data-fg="br-ref-run" data-id="${p.id}">${b.refInsight ? "Phân tích lại" : "Phân tích ngay"}</button><span class="muted">${b.refInsight ? `phân tích ${t(b.refInsight.at)} · ${b.refInsight.pages.map((x) => `${esc(x.name)} ${x.posts} bài`).join(", ")} · tự làm mới mỗi tuần` : "Bộ não sẽ tự phân tích ở lượt chạy tới"}</span></div>` : ""}
    ${b.refInsight?.text ? `<details><summary>Bài học từ page tham khảo</summary><div class="fg-ref-text">${mdLite(b.refInsight.text)}</div></details>` : ""}
  </div>`;
}

/** Mẫu video hook: clip nền của bạn (lấy lần lượt, không trùng) + câu hook to + nhạc → Reels dọc. */
const hookPrev = {};
function viewHook(p) {
  const h = p.brain.hookVideo, pv = hookPrev[p.id];
  const v = (k, d = "") => esc(h?.[k] ?? d);
  return `<details class="field fg-hook" ${h || pv ? "open" : ""}><summary>Mẫu video hook ${h ? `<span class="pill ok">đang bật</span>` : `<span class="muted">(Reels tự có video)</span>`}</summary>
    <p class="muted">Bộ não soạn bài Reels sẽ tự dựng video dọc. Hook hứa danh sách ("3 việc", "4 quy tắc") thì video có nhiều cảnh: hook 3 giây → từng ý 3–5 giây → câu kết mời bình luận, mỗi cảnh một clip nền. Hook một câu thì là một cảnh dài ${h?.seconds || 10} giây. Clip lấy <b>lần lượt</b> trong thư mục (không trùng, dùng hết mới quay vòng), nhạc lấy trong thư mục nhạc. Chỉ dùng clip/nhạc bạn tự quay hoặc có quyền dùng.</p>
    <div class="fg-brain-grid">
      <label class="field"><span>Thư mục clip nền (.mp4/.mov)</span><input data-hk="clipDir" data-id="${p.id}" value="${v("clipDir")}" placeholder="~/Desktop/clip-nen"></label>
      <label class="field"><span>Thư mục nhạc (tuỳ chọn, .mp3/.m4a)</span><input data-hk="musicDir" data-id="${p.id}" value="${v("musicDir")}" placeholder="~/Desktop/nhac"></label>
      <label class="field"><span>Độ dài video một cảnh (giây)</span><input type="number" min="5" max="30" data-hk="seconds" data-id="${p.id}" value="${v("seconds", 10)}"></label>
      <label class="fg-chk"><input type="checkbox" data-hk="brand" data-id="${p.id}" ${h?.brand === false ? "" : "checked"}> Ghi tên Page ở cuối video</label>
    </div>
    ${h ? `<div class="muted">${h.error ? `<span class="err">${esc(h.error)}</span>` : `${h.clips} clip nền (đã dùng ${h.usedClips} trong vòng này) · ${h.musicDir ? `${h.music} bài nhạc` : "không nhạc"}`}</div>` : ""}
    <div class="row"><button class="sm primary" data-fg="hk-save" data-id="${p.id}">${h ? "Lưu mẫu" : "Bật mẫu video"}</button>${h ? `<button class="sm ghost" data-fg="hk-off" data-id="${p.id}">Tắt</button>` : ""}</div>
    ${h ? `<label class="field"><span>Dựng thử: dòng đầu là hook, mỗi dòng sau là một ý, dòng bắt đầu bằng "Kết:" là câu kết (chỉ 1 dòng thì là video một cảnh)</span><textarea rows="4" data-hk="test" data-id="${p.id}" placeholder="26 tuổi, lương 9 triệu, để dành 40 triệu/năm nhờ 3 việc này&#10;1. Chia lương làm 3 hũ ngay ngày nhận&#10;2. Ghi mọi khoản chi trên 50k&#10;3. Tự nấu bữa trưa 4 ngày/tuần&#10;Kết: Bạn đang để dành được bao nhiêu?">${esc(pv?.script || "")}</textarea></label>
    <div class="row"><button class="sm" data-fg="hk-test" data-id="${p.id}">Dựng thử</button></div>` : ""}
    ${pv ? `<div class="fg-hook-prev"><video src="${esc(pv.url)}" controls playsinline></video><div class="muted">${pv.slides.length} cảnh · ${esc(pv.clips.join(", "))}${pv.music ? ` · ${esc(pv.music)}` : ""} · ${pv.seconds} giây · bản thử, không tính là đã dùng clip</div></div>` : ""}
  </details>`;
}

/* ------------------------------ Tăng tương tác ------------------------------ */
const ACT = { post: "Viết bài", reply: "Trả lời khách", plan: "Lập lịch", engage: "Tương tác", other: "Khác" };
async function viewGrowth() {
  const pages = S.pages.filter((p) => p.enabled);
  if (!pages.length) return `<div class="empty">Chưa có Page.</div>`;
  if (!pages.some((p) => p.id === insPage)) insPage = pages[0].id;
  let r = await api("GET", `/api/fbgraph/pages/${insPage}/growth`).catch(() => null);
  if (!r?.health) r = null; // chưa có bản đề xuất (server trả {ok:true})
  const sel = `<div class="row"><select data-fg="ins-page">${pages.map((p) => `<option value="${p.id}" ${p.id === insPage ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <button class="primary" data-fg="gr-make"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> ${r ? "Phân tích lại" : "Phân tích & đề xuất"}</button>${r ? `<span class="muted">cập nhật ${t(r.at)}</span>` : ""}</div>`;
  if (!r) return `${sel}<div class="empty">Bấm "Phân tích & đề xuất": app lấy số liệu 28 ngày, so dạng bài, đo tốc độ trả lời khách, rồi AI viết danh sách việc nên làm tuần này.</div>`;
  const h = r.health, rs = r.response;
  const tone = h.score >= 70 ? "ok" : h.score >= 45 ? "warn" : "bad";
  const trend = `${h.trendPct >= 0 ? "▲" : "▼"} ${Math.abs(h.trendPct)}%`;
  const maxF = Math.max(1, ...r.formats.map((f) => f.avg));
  return `${sel}
  <div class="fg-kpis">
    <div class="card fg-kpi fg-score ${tone}"><div class="muted">Sức khoẻ Page</div><b>${h.score}<small>/100</small></b></div>
    <div class="card fg-kpi"><div class="muted">Nhịp đăng</div><b>${h.postsPerWeek}<small> bài/tuần</small></b><div class="muted">bài gần nhất ${h.daysSinceLastPost ?? "?"} ngày trước</div></div>
    <div class="card fg-kpi"><div class="muted">Tương tác tuần này</div><b>${h.thisWeek.score.toLocaleString("vi-VN")}</b><div class="${h.trendPct >= 0 ? "ok-t" : "err"}">${trend} so tuần trước (${h.lastWeek.score.toLocaleString("vi-VN")})</div></div>
    <div class="card fg-kpi"><div class="muted">Tỷ lệ tương tác / bài</div><b>${h.engagementRate ?? "—"}<small>%</small></b><div class="muted">trên số người theo dõi</div></div>
    <div class="card fg-kpi"><div class="muted">Trả lời khách (14 ngày)</div><b>${rs.replyRate ?? "—"}<small>%</small></b><div class="muted">${rs.medianReplyMin != null ? `trung vị ${rs.medianReplyMin < 60 ? rs.medianReplyMin + " phút" : Math.round(rs.medianReplyMin / 60) + " giờ"}` : "chưa có dữ liệu"}</div></div>
  </div>
  ${r.summary ? `<section class="card za-card"><h3>Nhận xét</h3><p>${esc(r.summary)}</p></section>` : ""}
  <section class="card za-card"><h3>Việc nên làm tuần này</h3>
    ${r.actions.length ? `<ol class="fg-acts">${r.actions.map((a) => `<li class="${a.done ? "done" : ""}"><div><b>${esc(a.title)}</b> <span class="pill">${ACT[a.type]}</span>${a.type === "post" || a.type === "engage" ? ` <span class="pill">${a.format === "reel" ? "Reels" : "Bài viết"} · ${a.hour}h${a.count > 1 ? ` · ${a.count} bài` : ""}</span>` : ""}</div>
      <div class="muted">${esc(a.why)}</div>
      <div class="row">${a.done ? `<span class="pill ok">Đã làm</span>` : a.type === "post" || a.type === "engage" ? `<button class="sm primary" data-fg="gr-run" data-id="${a.id}">Tạo ${Math.min(a.count, 3)} bài nháp</button>` : a.type === "reply" ? `<button class="sm primary" data-fg="gr-inbox">Mở bình luận chờ trả lời</button>` : a.type === "plan" ? `<button class="sm primary" data-fg="gr-plan">Mở lịch nội dung</button>` : ""}
        <button class="sm ghost" data-fg="gr-done" data-id="${a.id}" data-done="${a.done ? 1 : 0}">${a.done ? "Bỏ đánh dấu" : "Đánh dấu đã làm"}</button></div></li>`).join("")}</ol>` : `<div class="empty">AI chưa trả về việc nào, bấm Phân tích lại.</div>`}
  </section>
  <section class="card za-card"><h3>Dạng bài nào hiệu quả <span class="muted">· điểm TB 8 tuần</span></h3>
    ${r.formats.length ? `<div class="fg-formats">${r.formats.map((f) => `<div class="fg-frow"><span>${esc(f.label)}</span><div class="fg-fbar"><i style="width:${Math.round((f.avg / maxF) * 100)}%"></i></div><b>${f.avg}</b><span class="muted">${f.posts} bài</span></div>`).join("")}</div>` : `<div class="empty">Chưa có bài.</div>`}
    <p class="muted">Giờ hiệu quả: <b>${r.topHours.map((x) => x + "h").join(", ") || "—"}</b> · ngày tốt: <b>${r.bestDays.map((d) => DAYS[d]).join(", ") || "—"}</b></p>
  </section>
  <section class="card za-card"><h3>Trả lời khách</h3>
    <p>${rs.customerItems} lượt khách bình luận/nhắn trong 14 ngày, đã trả lời ${rs.replied}. ${rs.unanswered ? `<b class="err">Đang chờ: ${rs.unansweredComments} bình luận, ${rs.unansweredMessages} tin nhắn</b>${rs.oldestUnansweredHours != null ? ` (lâu nhất ${rs.oldestUnansweredHours} giờ)` : ""}. <a href="#" data-fg="gr-inbox">Trả lời ngay</a>` : "Không còn ai chờ."}</p>
    <p class="hint">Trả lời trong vài giờ đầu giúp bài được Facebook phân phối thêm. Bật chế độ "AI soạn, tôi duyệt" hoặc "Tự trả lời câu hỏi thường gặp" ở Hộp thư Page để nhanh hơn.</p>
  </section>`;
}

/* ------------------------------- Truyện dài kỳ ------------------------------- */
const SST = { draft: "Bản nháp", running: "Đang chạy", paused: "Tạm dừng", done: "Đã xong" };
let SERIES = [];
const YTS = { waiting: "YouTube: chờ duyệt", approved: "YouTube: sắp tải lên", "no-channel": "YouTube: chưa nối kênh", uploading: "YouTube: đang tải lên" };
const VST = { queued: "chờ dựng video", rendering: "đang dựng video", ready: "video xong", failed: "dựng video lỗi" };
function epVideo(s, e) {
  if (!e.video) return "";
  const v = e.video, yl = e.yt?.long, ys = e.yt?.short;
  const ytPill = yl ? (yl.status === "ok" ? `<a class="pill ok" href="${esc(yl.url)}" target="_blank" rel="noopener">YouTube ${yl.privacy === "private" ? "(hẹn giờ)" : ""}</a>` : yl.status === "failed" ? `<span class="pill bad" title="${esc(yl.error || "")}">YouTube lỗi</span>` : `<span class="pill info">YouTube: đang tải lên</span>`) : e.yt ? `<span class="pill">${esc(YTS[e.yt.status] || e.yt.status)}</span>` : "";
  const sPill = ys?.status === "ok" ? `<a class="pill ok" href="${esc(ys.url)}" target="_blank" rel="noopener">Shorts</a>` : ys?.status === "failed" ? `<span class="pill bad" title="${esc(ys.error || "")}">Shorts lỗi</span>` : "";
  return `<div class="row fg-epv"><span class="pill ${v.status === "ready" ? "ok" : v.status === "failed" ? "bad" : "info"}" title="${esc(v.error)}">🎬 ${VST[v.status] || v.status}${v.duration ? ` · ${Math.round(v.duration / 60)} phút` : ""}</span>
    ${v.long ? `<a href="${esc(v.long)}" target="_blank" rel="noopener">xem video</a>` : ""}
    ${v.short ? `<a href="${esc(v.short)}" download>tải bản TikTok</a> <button class="sm ghost" data-fg="st-tt" data-id="${s.id}" data-n="${e.n}">chép chú thích TikTok</button>` : ""}
    ${ytPill} ${sPill}
    ${v.status === "ready" && !s.auto && !e.approved && !(e.yt?.long) ? `<button class="sm primary" data-fg="st-ok" data-id="${s.id}" data-n="${e.n}">Duyệt tập ${e.n}</button>` : ""}
    ${v.status === "failed" || (v.status === "ready" && !e.yt?.long) ? `<button class="sm ghost" data-fg="st-rr" data-id="${s.id}" data-n="${e.n}">Dựng lại</button>` : ""}</div>`;
}
async function viewStory() {
  const all = SERIES = await api("GET", "/api/fbgraph/series").catch(() => []);
  const pages = S.pages.filter((p) => p.enabled);
  const def = pages.find((p) => /ai/i.test(p.name)) || pages[0];
  const form = `<section class="card za-card"><h3>Tạo truyện mới</h3>
    <p class="muted">AI dựng thế giới, nhân vật, mạch truyện và dàn ý từng tập. Sau đó app viết từng tập nối tiếp (nhớ mọi tình tiết trước), đăng đều theo lịch. Bật bình chọn: cuối mỗi tập độc giả chọn A/B, tập sau viết theo lựa chọn nhiều hơn.</p>
    <div class="row"><label class="field"><span>Page</span><select id="st-page"><option value="">(Không đăng Facebook)</option>${pages.map((p) => `<option value="${p.id}" ${p.id === def?.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      <label class="field" style="flex:1"><span>Tên truyện (để trống AI tự đặt)</span><input id="st-title"></label>
      <label class="field" style="flex:1"><span>Thể loại</span><input id="st-genre" value="Truyện ma Việt Nam" list="st-genres"><datalist id="st-genres"><option value="Truyện ma Việt Nam"><option value="Truyện ma đô thị, kể như chuyện có thật"><option value="Kinh dị tâm lý"><option value="Khoa học viễn tưởng về AI"></datalist></label></div>
    <label class="field"><span>Ý tưởng (để trống AI tự nghĩ)</span><textarea id="st-idea" rows="3" placeholder="vd: Năm 2077 ở Sài Gòn, một AI chăm sóc người già bắt đầu mơ. Cô kỹ sư phát hiện giấc mơ của nó là ký ức của một người đã mất…"></textarea></label>
    <label class="field"><span>Giọng văn (tuỳ chọn)</span><input id="st-tone" placeholder="vd: hồi hộp, có chút hài hước, triết lý nhẹ"></label>
    <div class="fg-brain-grid">
      <label class="field"><span>Số tập</span><input id="st-eps" type="number" min="3" max="100" value="20"></label>
      <label class="field"><span>Tập mỗi tuần</span><input id="st-week" type="number" min="1" max="7" value="3"></label>
      <label class="field"><span>Giờ đăng (0–23)</span><input id="st-hour" type="number" min="0" max="23" value="21"></label>
      <label class="field"><span>Số chữ mỗi tập</span><input id="st-words" type="number" min="250" max="2500" step="50" value="1200"></label>
    </div>
    <div class="row"><label class="fg-chk"><input type="checkbox" id="st-vote" checked> Độc giả bình chọn A/B cuối mỗi tập</label>
      <label class="fg-chk"><input type="checkbox" id="st-auto"> Tự đăng, không chờ duyệt</label></div>
    <div class="row"><label class="fg-chk"><input type="checkbox" id="st-video" checked> 🎬 Làm video có giọng đọc: YouTube (video dài) + bản dọc cho TikTok/Shorts + Facebook (nếu chọn Page)</label></div>
    <p class="muted">Video dựng ngay trên máy: giọng đọc tiếng Việt của macOS, phụ đề, nền tối và tiếng ù tự tạo (không dùng nhạc hay hình của ai). YouTube tự đăng qua API khi tập được duyệt. TikTok: app làm sẵn file dọc và chú thích, bạn tải về rồi tự đăng.</p>
    <button class="primary" data-fg="st-create"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> Dựng truyện</button>
  </section>`;
  const card = (s) => `<section class="card za-card fg-brain ${s.status === "running" ? "on" : ""}">
    <div class="fg-brain-h"><b>📖 ${esc(s.title)}</b> <span class="pill ${s.status === "running" ? "ok" : ""}">${SST[s.status]}</span>
      <span class="muted">${esc([s.page, s.video?.on ? "🎬 YouTube" + (s.video.shorts ? " + TikTok/Shorts" : "") : ""].filter(Boolean).join(" · "))} · ${s.eps.filter((e) => e.text).length}/${s.episodes} tập · ${s.perWeek} tập/tuần lúc ${s.hour}h${s.interactive ? " · có bình chọn" : ""}</span>
      ${s.status === "running" ? `<button class="sm" data-fg="st-pause" data-id="${s.id}">Tạm dừng</button>` : s.status !== "done" ? `<button class="sm primary" data-fg="st-start" data-id="${s.id}">Bắt đầu</button>` : ""}
      ${s.status !== "done" ? `<button class="sm" data-fg="st-write" data-id="${s.id}">Viết tập tiếp ngay</button>` : ""}
      <button class="sm ghost" data-fg="st-del" data-id="${s.id}">Xoá</button></div>
    <p><i>${esc(s.bible?.logline || "")}</i></p>
    <details><summary>Thế giới &amp; nhân vật</summary><p>${esc(s.bible?.world || "")}</p>
      <ul>${(s.bible?.characters || []).map((c) => `<li><b>${esc(c.name)}</b> — ${esc(c.role)}: ${esc(c.desc)}</li>`).join("")}</ul><p class="muted">Mạch truyện: ${esc(s.bible?.arcs || "")}</p></details>
    <details><summary>Dàn ý ${s.outline.length} tập</summary><ol class="fg-ideas">${s.outline.map((o) => { const e = s.eps.find((x) => x.n === o.n && x.text); return `<li><b>${esc(e?.title || o.title)}</b>${e ? ` <span class="pill ${e.postStatus === "published" || e.postStatus === "scheduled" ? "ok" : "info"}">${esc(ST[e.postStatus] || e.postStatus)} · ${t(e.at)}</span>${e.url ? ` <a href="${esc(e.url)}" target="_blank" rel="noopener">mở</a>` : ""}${e.votes ? ` <span class="muted">A ${e.votes.A} · B ${e.votes.B}${e.choice ? ` → ${e.choice}` : ""}</span>` : ""}` : ""}<div class="muted">${esc(e?.summary || o.beats)}</div>${e ? epVideo(s, e) : ""}</li>`; }).join("")}</ol>
      ${s.status !== "done" ? `<button class="sm ghost" data-fg="st-replan" data-id="${s.id}">Lập lại dàn ý các tập chưa viết</button>` : ""}</details>
    <div class="fg-brain-grid">
      <label class="field"><span>Tập mỗi tuần</span><input type="number" min="1" max="7" data-fg="st" data-id="${s.id}" name="perWeek" value="${s.perWeek}"></label>
      <label class="field"><span>Giờ đăng</span><input type="number" min="0" max="23" data-fg="st" data-id="${s.id}" name="hour" value="${s.hour}"></label>
      <label class="field"><span>Số chữ mỗi tập</span><input type="number" min="250" max="${s.video?.on ? 2500 : 1500}" step="50" data-fg="st" data-id="${s.id}" name="words" value="${s.words}"></label>
      <label class="field"><span>Page Facebook</span><select data-fg="st" data-id="${s.id}" name="pageId">${s.video?.on ? `<option value="">(Không đăng Facebook)</option>` : ""}${S.pages.filter((p) => p.enabled).map((p) => `<option value="${p.id}" ${p.id === s.pageId ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      ${s.video?.on ? `<label class="field"><span>Tốc độ đọc (120–220)</span><input type="number" min="120" max="220" step="5" data-fg="st" data-id="${s.id}" name="v.rate" value="${s.video.rate || 165}"></label>` : ""}
    </div>
    <div class="row"><label class="fg-chk"><input type="checkbox" data-fg="st" data-id="${s.id}" name="interactive" ${s.interactive ? "checked" : ""}> Bình chọn A/B</label>
      <label class="fg-chk"><input type="checkbox" data-fg="st" data-id="${s.id}" name="auto" ${s.auto ? "checked" : ""}> Tự đăng, không chờ duyệt</label>
      ${s.video?.on ? `<label class="fg-chk"><input type="checkbox" data-fg="st" data-id="${s.id}" name="v.shorts" ${s.video.shorts ? "checked" : ""}> Bản dọc TikTok/Shorts</label><label class="fg-chk"><input type="checkbox" data-fg="st" data-id="${s.id}" name="v.youtube" ${s.video.youtube ? "checked" : ""}> Đăng YouTube</label><label class="fg-chk"><input type="checkbox" data-fg="st" data-id="${s.id}" name="v.facebook" ${s.video.facebook ? "checked" : ""}> Đăng video lên Page</label>` : ""}</div>
    ${s.log?.length ? `<details><summary>Nhật ký (${s.log.length})</summary><ul class="fg-log">${s.log.slice(0, 10).map((l) => `<li><span class="muted">${t(l.at)}</span> ${esc(l.text)}</li>`).join("")}</ul></details>` : ""}
  </section>`;
  return `${all.map(card).join("")}${form}`;
}

/* ------------------------------- Kho truyện video ------------------------------- */
const BST = { writing: ["info", "Đang viết"], draft: ["", "Đã viết xong"], queued: ["info", "Chờ dựng video"], rendering: ["info", "Đang dựng video"], ready: ["warn", "Video xong, chờ duyệt"], scheduled: ["ok", "Đã lên lịch đăng"], published: ["ok", "Đã đăng xong"], failed: ["bad", "Lỗi"] };
const PF = { youtube: "YouTube", facebook: "Facebook", tiktok: "TikTok" };
const IST = { waiting: "chờ tới giờ tải lên", uploading: "đang tải lên", scheduled: "đã hẹn giờ", ok: "đã đăng", failed: "lỗi", manual: "bạn tự đăng", done: "đã đăng" };
let BANK = null;
async function viewBank() {
  const b = BANK = await api("GET", "/api/storybank");
  const st = b.settings;
  const pages = S.pages.filter((p) => p.enabled);
  const fmtName = (id) => b.formats.find((f) => f.id === id)?.name || id;
  const dur = (sec) => sec >= 60 ? `${Math.round(sec / 60)} phút` : `${sec} giây`;
  const groups = ["ready", "writing", "draft", "queued", "rendering", "failed", "scheduled", "published"];
  const card = (x) => {
    const [cls, label] = BST[x.status] || ["", x.status];
    return `<section class="card za-card fg-bank-item">
      <div class="fg-brain-h"><b>👻 ${esc(x.title)}</b> <span class="pill ${cls}">${label}${x.progress ? ` · ${esc(x.progress)}` : ""}</span>
        <span class="muted">${x.wordCount ? `${x.wordCount} chữ · ~${Math.round(x.wordCount / 170)} phút đọc · ` : ""}${esc(fmtName(x.formatId))}</span>
        <button class="sm ghost" data-fg="bk-del" data-id="${x.id}">Xoá</button></div>
      <p><i>${esc(x.logline)}</i></p>
      ${x.error ? `<div class="alert err">${esc(x.error)} <button class="sm" data-fg="bk-retry" data-id="${x.id}">Thử lại</button></div>` : ""}
      ${x.text ? `<details><summary>Đọc truyện</summary><div class="fg-bank-text">${esc(x.text).replace(/\n/g, "<br>")}</div></details>` : ""}
      ${x.status === "draft" ? `<div class="row"><select data-fg-sel="${x.id}">${b.formats.map((f) => `<option value="${f.id}" ${f.id === x.formatId ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select><button class="sm primary" data-fg="bk-choose" data-id="${x.id}">🎬 Làm video truyện này</button></div>` : ""}
      ${x.video ? `<div class="fg-bank-vids">${x.video.long ? `<a href="${esc(x.video.long.url)}" target="_blank" rel="noopener">▶ Video dài (${dur(x.video.long.duration)})</a>` : ""}${x.video.parts.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">▶ Tập ${p.n}/${p.of} (${dur(p.duration)})</a>`).join("")}</div>` : ""}
      ${x.status === "ready" ? `<div class="row"><button class="sm primary" data-fg="bk-approve" data-id="${x.id}">✅ Duyệt và lên lịch đăng</button><button class="sm ghost" data-fg="bk-unchoose" data-id="${x.id}">Bỏ, không làm video</button></div>` : ""}
      ${x.items?.length ? `<details ${x.status === "scheduled" ? "open" : ""}><summary>Lịch đăng (${x.items.length})</summary><ul class="fg-log">${x.items.slice().sort((a, c) => Date.parse(a.at) - Date.parse(c.at)).map((it) => `<li><span class="muted">${t(it.at)}</span> <b>${PF[it.platform]}</b> ${it.kind === "long" ? "video dài" : `tập ${it.n}`} — <span class="pill ${it.status === "ok" || it.status === "done" ? "ok" : it.status === "failed" ? "bad" : it.status === "manual" ? "warn" : ""}" title="${esc(it.error || "")}">${IST[it.status] || it.status}</span>${it.url ? ` <a href="${esc(it.url)}" target="_blank" rel="noopener">mở</a>` : ""}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  };
  const sorted = b.stories.slice().sort((a, c) => groups.indexOf(a.status) - groups.indexOf(c.status));
  const counts = groups.map((g) => [g, b.stories.filter((x) => x.status === g).length]).filter(([, n]) => n);
  return `<section class="card za-card"><h3>Kho truyện video</h3>
      <p class="muted">Quy trình: <b>1.</b> AI viết trước hàng loạt truyện → <b>2.</b> bạn đọc và chọn truyện nào làm video, theo format nào → <b>3.</b> app dựng video trên máy → <b>4.</b> bạn duyệt → app lên lịch: YouTube và Facebook tự đăng đúng giờ, TikTok app làm sẵn file và chú thích để bạn tự đăng.</p>
      ${counts.length ? `<p>${counts.map(([g, n]) => `<span class="pill ${BST[g][0]}">${BST[g][1]}: ${n}</span>`).join(" ")}${b.writing ? ` <span class="muted">· AI đang viết ở nền…</span>` : ""}${b.rendering ? ` <span class="muted">· đang dựng video…</span>` : ""}</p>` : ""}
    </section>
    ${b.tiktok.length ? `<section class="card za-card"><h3>TikTok cần đăng</h3><ul class="fg-posts">${b.tiktok.slice(0, 8).map((x) => `<li class="${x.due ? "fg-due" : ""}"><div><span class="pill ${x.due ? "bad" : ""}">${x.due ? "Đăng hôm nay" : t(x.at)}</span> <b>${esc(x.title)}</b> — Tập ${x.n}</div>
      <div class="row"><a class="btn sm" href="${esc(x.url)}" download>Tải video</a><button class="sm" data-fg="bk-ttcap" data-id="${x.sid}" data-key="${x.key}">Chép chú thích</button><button class="sm primary" data-fg="bk-ttdone" data-id="${x.sid}" data-key="${x.key}">Đã đăng</button></div></li>`).join("")}</ul></section>` : ""}
    <section class="card za-card"><h3>Viết trước hàng loạt</h3>
      <div class="fg-brain-grid">
        <label class="field"><span>Số truyện</span><input id="bk-count" type="number" min="1" max="20" value="5"></label>
        <label class="field"><span>Format</span><select id="bk-format">${b.formats.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></label>
        <label class="field"><span>Số chữ mỗi truyện (để trống theo format)</span><input id="bk-words" type="number" min="800" max="9000" step="100" placeholder="3500"></label>
        <label class="field"><span>Thể loại</span><input id="bk-genre" value="${esc(st.genre)}" list="st-genres"></label>
      </div>
      <label class="field"><span>Định hướng (tuỳ chọn)</span><input id="bk-idea" placeholder="vd: truyện ở bệnh viện, ký túc xá, nghề bốc mộ, chợ đêm miền Tây…"></label>
      <button class="primary" data-fg="bk-batch"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> Viết hàng loạt</button>
      <p class="muted">Mỗi truyện được viết theo từng phần để giữ mạch, khoảng 1–2 phút mỗi phần. App viết ở nền, khởi động lại vẫn viết tiếp.</p>
    </section>
    ${sorted.map(card).join("")}
    <details class="card za-card"><summary><b>Format học từ kênh tham khảo</b> (số liệu YouTube)</summary>
      <table class="fg-table"><tr><th>Kênh</th><th>Người đăng ký</th><th>Format</th><th>Nhịp đăng</th><th>Lượt xem trung vị</th></tr>${b.refs.map((r) => `<tr><td><b>${esc(r.name)}</b><div class="muted">${esc(r.title)}</div></td><td>${r.subs.toLocaleString("vi-VN")}</td><td>${esc(r.format)}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ""}</td><td>${esc(r.cadence)}</td><td>${r.median.toLocaleString("vi-VN")}</td></tr>`).join("")}</table>
      <ul>${b.formats.map((f) => `<li><b>${esc(f.name)}</b>: ${esc(f.desc)}</li>`).join("")}</ul>
      <p class="muted">App chỉ học cách trình bày (độ dài, cách chia tập, kiểu tiêu đề, nhịp đăng), không lấy nội dung truyện của kênh nào.</p></details>
    <details class="card za-card"><summary><b>Cài đặt đăng</b></summary><div class="fg-brain-grid">
      <label class="field"><span>Tên kênh (đọc ở đầu video)</span><input data-fg="bk-set" name="channel" value="${esc(st.channel)}" placeholder="để trống: lấy tên kênh YouTube"></label>
      <label class="field"><span>Page Facebook</span><select data-fg="bk-set" name="pageId"><option value="">(Không đăng Facebook)</option>${pages.map((p) => `<option value="${p.id}" ${p.id === st.pageId ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      <label class="field"><span>Giờ đăng tập ngắn</span><input type="number" min="0" max="23" data-fg="bk-set" name="hourShorts" value="${st.hourShorts}"></label>
      <label class="field"><span>Giờ đăng video dài</span><input type="number" min="0" max="23" data-fg="bk-set" name="hourLong" value="${st.hourLong}"></label>
      <label class="field"><span>Video dài mỗi tuần</span><input type="number" min="1" max="7" data-fg="bk-set" name="longPerWeek" value="${st.longPerWeek}"></label>
      <label class="field"><span>YouTube tải tối đa/ngày</span><input type="number" min="1" max="6" data-fg="bk-set" name="ytPerDay" value="${st.ytPerDay}"></label>
      <label class="field"><span>Tốc độ đọc (120–220)</span><input type="number" min="120" max="220" step="5" data-fg="bk-set" name="rate" value="${st.rate}"></label>
    </div><label class="fg-chk"><input type="checkbox" data-fg="bk-set" name="auto" ${st.auto ? "checked" : ""}> Dựng xong tự lên lịch, không chờ duyệt</label></details>`;
}

/* ------------------------------- Nick cá nhân ------------------------------- */
function viewPersonal() {
  return `<section class="card za-card"><h3>Nick cá nhân</h3>
    <p class="muted">Facebook không có API đăng lên trang cá nhân. App soạn nháp và nhắc đúng giờ, bạn bấm <b>Sao chép &amp; mở Facebook</b> rồi tự dán và đăng.</p>
    <div class="row"><input id="pn-topic" style="flex:1" placeholder="Chủ đề, vd: chuyện khởi nghiệp, hậu trường đóng hàng…"><input type="datetime-local" id="pn-when" title="Giờ nhắc"><button class="primary" data-fg="pn-ai"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI soạn</button></div>
  </section>
  <section class="card za-card"><ul class="fg-posts">${S.personal.map((x) => {
    const due = x.status === "draft" && x.remindAt && Date.parse(x.remindAt) <= Date.now();
    return `<li class="${due ? "fg-due" : ""}"><div><span class="pill ${x.status === "done" ? "ok" : due ? "bad" : ""}">${x.status === "done" ? "Đã đăng" : due ? "Đến giờ đăng" : "Nháp"}</span>
      <span class="muted">nhắc lúc</span> <input type="datetime-local" data-fg="pn-when" data-id="${x.id}" value="${localInput(x.remindAt)}"></div>
      <textarea data-fg="pn-text" data-id="${x.id}" rows="4">${esc(x.text)}</textarea>
      <div class="row">${x.status !== "done" ? `<button class="sm primary" data-fg="pn-copy" data-id="${x.id}">Sao chép &amp; mở Facebook</button><button class="sm" data-fg="pn-done" data-id="${x.id}">Đánh dấu đã đăng</button>` : ""}<button class="sm ghost" data-fg="pn-del" data-id="${x.id}">Xoá</button></div></li>`;
  }).join("") || `<div class="empty">Chưa có nháp.</div>`}</ul></section>`;
}

/* --------------------------------- render --------------------------------- */
async function render() {
  const root = $("#fg-root");
  if (!root) return;
  try { S = await api("GET", "/api/fbgraph"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  // Đang xem một Fanpage (thanh bên, id fbp_<pageId>) → chỉ Page đó: bài, lịch nội dung, số liệu.
  const only = String(window.__acc || "").startsWith("fbp_") ? window.__acc.slice(4) : "";
  if (only && S.pages.some((p) => p.id === only)) {
    S.allPages = S.pages;
    S.pages = S.pages.filter((p) => p.id === only);
    S.posts = S.posts.filter((p) => (p.pageIds || []).includes(only));
    S.plans = S.plans.filter((p) => (p.pageIds || []).includes(only));
    insPage = only;
  }
  const tabs = [["connect", "Kết nối"], ["brain", "Não tự động"], ["growth", "Tăng tương tác"], ["schedule", "Lịch đăng"], ["inbox", "Hộp thư Page"], ["insights", "Số liệu"]];
  const body = sub === "connect" ? viewConnect() : sub === "brain" ? viewBrain() : sub === "growth" ? await viewGrowth() : sub === "bank" ? await viewBank() : sub === "story" ? await viewStory() : sub === "schedule" ? viewSchedule() : sub === "inbox" ? viewInbox() : sub === "insights" ? await viewInsights() : viewPersonal();
  root.innerHTML = `<p class="muted">Fanpage qua API chính thức của Meta (Graph API ${esc(S.version)}): ổn định, không cần cookie hay Chrome. ${S.allPages ? `Đang xem riêng Page <b>${esc(S.pages[0].name)}</b> (chọn “Tất cả tài khoản” ở thanh bên để xem đủ ${S.allPages.length} Page).` : `${S.pages.length} Page đã kết nối.`}</p>
    ${body}`;
  syncNav(tabs);
  if (sub === "schedule") media = [...(editing?.media || [])];
}

// Các mục con của Fanpage nằm ở thanh bên: tô mục đang mở, đặt tiêu đề trang, số nhắc việc cho Nick cá nhân.
const SUB_LABEL = { connect: "Kết nối", brain: "Não tự động", growth: "Tăng tương tác", bank: "Kho truyện video", story: "Truyện dài kỳ", schedule: "Lịch đăng", inbox: "Hộp thư Page", insights: "Số liệu", personal: "Nick cá nhân" };
function syncNav() {
  if (!document.querySelector('.tab[data-tab="fbgraph"].active')) return;
  document.querySelectorAll('#nav button[data-tab="fbgraph"]').forEach((b) => b.classList.toggle("active", b.dataset.sub === sub));
  const t = document.querySelector("#page-title");
  if (t) t.textContent = `Fanpage · ${SUB_LABEL[sub] || ""}`;
  const bd = document.querySelector("#badge-fg-personal");
  if (bd) { bd.textContent = S?.dueReminders || 0; bd.hidden = !S?.dueReminders; }
}

function readCompose(root) {
  return { text: root.querySelector("#fg-text").value, link: root.querySelector("#fg-link").value, format: root.querySelector("#fg-format").value,
    firstComment: root.querySelector("#fg-first").value, pageIds: picked(root, "fg-pg"), scheduledAt: fromInput(root.querySelector("#fg-when").value), media, topic: root.querySelector("#fg-topic").value };
}
const drawMedia = (root) => { root.querySelector("#fg-media").innerHTML = media.map((m, i) => `<span class="pill">${m.type === "video" ? "🎬" : "🖼"} ${esc(m.url.split("/").pop())} <a href="#" data-fg="rm-media" data-i="${i}">×</a></span>`).join(""); };
const busy = async (btn, fn) => { if (btn) btn.disabled = true; try { return await fn(); } catch (e) { toast(e.message, "bad"); } finally { if (btn) btn.disabled = false; } };

async function onClick(e) {
  const tb = e.target.closest("[data-fg-sub]");
  if (tb) { e.preventDefault(); sub = tb.dataset.fgSub; editing = null; return render(); }
  const b = e.target.closest("[data-fg]");
  if (!b || b.tagName === "SELECT" || b.tagName === "INPUT" && b.type !== "checkbox" || b.tagName === "TEXTAREA") return;
  const root = $("#fg-root"), k = b.dataset.fg, pid = b.dataset.id;
  if (b.tagName === "A") e.preventDefault();
  if (k === "toggle") return busy(null, async () => { await api("PATCH", `/api/fbgraph/pages/${pid}`, { enabled: b.checked }); render(); });
  // Lịch đăng: chỉ đổi cách xem, không gọi server.
  if (k.startsWith("cal-")) {
    if (k === "cal-view") calView = b.dataset.v;
    else if (k === "cal-prev" || k === "cal-next") { const d = new Date(Date.UTC(calMonth.y, calMonth.m + (k === "cal-next" ? 1 : -1), 1)); calMonth = { y: d.getUTCFullYear(), m: d.getUTCMonth() }; }
    else if (k === "cal-today") calMonth = null;
    else if (k === "cal-pick") calPick = calPick === pid ? "" : pid;
    else if (k === "cal-day") {
      // 09:00 giờ Việt Nam của ngày được bấm = 02:00 UTC.
      const [yy, mm, dd] = b.dataset.day.split("-").map(Number);
      editing = { ...(editing || {}), scheduledAt: new Date(Date.UTC(yy, mm - 1, dd, 2, 0)).toISOString() };
      await render();
      $("#fg-when")?.scrollIntoView({ behavior: "smooth", block: "center" });
      $("#fg-text")?.focus({ preventScroll: true });
      return;
    }
    return render();
  }
  if (b.tagName !== "BUTTON" && b.tagName !== "A") return;
  await busy(b, async () => {
    switch (k) {
      case "save-app": await api("PUT", "/api/fbgraph/app", { appId: $("#fg-appid").value, appSecret: $("#fg-secret").value }); toast("Đã lưu"); break;
      case "oauth": { const r = await api("POST", "/api/fbgraph/oauth/start"); window.open(r.url, "_blank", "noopener"); toast("Đăng nhập trong cửa sổ mới, xong quay lại đây"); setTimeout(render, 15000); return; }
      case "token": { const r = await api("POST", "/api/fbgraph/token", { token: $("#fg-token").value }); toast(`${r.connection.name}: ${r.pages} Page`); break; }
      case "sync": await api("POST", `/api/fbgraph/connections/${pid}/sync`); toast("Đã lấy lại danh sách Page"); break;
      case "del-conn": if (!confirm(`Gỡ kết nối ${b.dataset.label} và các Page của nó khỏi app?`)) return; await api("DELETE", `/api/fbgraph/connections/${pid}`); break;
      case "check": { const r = await api("POST", `/api/fbgraph/pages/${pid}/check`); toast(r.error ? r.error : `${r.name}: token còn hoạt động`, r.error ? "bad" : "ok"); break; }
      case "ai-write": {
        const topic = $("#fg-topic").value.trim(), c = readCompose(root);
        if (!topic) throw new Error("nhập chủ đề để AI viết");
        if (!c.pageIds.length) throw new Error("chọn Page trước để AI viết đúng giọng");
        const p = await api("POST", "/api/fbgraph/posts/draft", { topic, pageIds: c.pageIds, format: c.format, status: "draft" });
        // giữ trên form để sửa; bản nháp đã lưu
        editing = { ...p, media: c.media, link: c.link, firstComment: c.firstComment, scheduledAt: c.scheduledAt };
        toast("AI đã viết xong, xem và sửa rồi duyệt"); break;
      }
      case "save-approve": case "save-draft": {
        const c = readCompose(root);
        let p = editing?.id ? await api("PATCH", `/api/fbgraph/posts/${editing.id}`, { ...c, status: "review" }) : await api("POST", "/api/fbgraph/posts", { ...c, status: "review" });
        if (k === "save-approve") { p = await api("POST", `/api/fbgraph/posts/${p.id}/approve`, {}); toast(p.scheduledAt ? `Đã lên lịch ${t(p.scheduledAt)}` : "Đang đăng…"); }
        else toast("Đã lưu, bài ở Chờ duyệt");
        editing = null; media = []; break;
      }
      case "cancel-edit": editing = null; break;
      case "rm-media": media.splice(Number(b.dataset.i), 1); return drawMedia(root);
      case "edit": editing = S.posts.find((x) => x.id === pid); await render(); $("#fg-text")?.scrollIntoView({ behavior: "smooth", block: "center" }); return;
      case "approve": await api("POST", `/api/fbgraph/posts/${pid}/approve`, {}); toast("Đã duyệt"); break;
      case "retry": await api("POST", `/api/fbgraph/posts/${pid}/retry`); toast("Đang đăng lại"); break;
      case "del-post": if (!confirm("Xoá bài này?")) return; await api("DELETE", `/api/fbgraph/posts/${pid}`); break;
      case "save-plan":
        await api("POST", "/api/fbgraph/plans", { topics: $("#pl-topics").value, times: $("#pl-times").value, aheadDays: $("#pl-ahead").value, weekdays: picked(root, "pl-wd").map(Number), pageIds: picked(root, "pl-pg"), extra: $("#pl-extra").value });
        toast("Đã lưu lịch, AI bắt đầu soạn nháp"); break;
      case "del-plan": await api("DELETE", `/api/fbgraph/plans/${pid}`); break;
      case "poll": { const r = await api("POST", `/api/fbgraph/pages/${pid}/poll`); toast(`${r.added} tin/bình luận mới`); break; }
      case "faq-add": $("#fg-faq").insertAdjacentHTML("beforeend", faqRow({})); return;
      case "faq-rm": b.closest(".fg-faq").remove(); return;
      case "faq-save": await api("PUT", "/api/fbgraph/faq", { faq: [...root.querySelectorAll(".fg-faq")].map((r) => ({ keywords: r.querySelector(".fq-k").value, answer: r.querySelector(".fq-a").value })) }); toast("Đã lưu câu hỏi thường gặp"); break;
      case "ov-refresh": await api("POST", "/api/fbgraph/insights-overview"); toast("Đang lấy số liệu mọi Page, khoảng 1 phút…"); break;
      case "ov-range": ovRange = b.dataset.v; break;
      case "ins-refresh": await api("POST", `/api/fbgraph/pages/${insPage}/insights`); break;
      case "ins-suggest": await api("POST", `/api/fbgraph/pages/${insPage}/suggest`); break;
      case "idea": await api("POST", `/api/fbgraph/pages/${insPage}/ideas/${pid}`); toast("Đã tạo nháp, xem ở Chờ duyệt hoặc Lịch đăng"); break;
      case "pn-ai": { const topic = $("#pn-topic").value.trim(); if (!topic) throw new Error("nhập chủ đề"); await api("POST", "/api/fbgraph/personal", { topic, remindAt: fromInput($("#pn-when").value) }); break; }
      case "pn-copy": {
        const x = S.personal.find((y) => y.id === pid);
        await navigator.clipboard.writeText(root.querySelector(`textarea[data-id="${pid}"]`)?.value || x.text).catch(() => {});
        window.open("https://www.facebook.com/", "_blank", "noopener");
        toast("Đã sao chép. Dán vào ô \"Bạn đang nghĩ gì?\" rồi đăng, xong quay lại bấm Đánh dấu đã đăng"); return;
      }
      case "pn-done": await api("PATCH", `/api/fbgraph/personal/${pid}`, { status: "done" }); break;
      case "pn-del": await api("DELETE", `/api/fbgraph/personal/${pid}`); break;
      case "st-create": {
        toast("AI đang dựng thế giới, nhân vật và dàn ý — khoảng 30–60 giây…");
        const f = (x) => root.querySelector(x).value;
        await api("POST", "/api/fbgraph/series", { pageId: f("#st-page"), title: f("#st-title"), genre: f("#st-genre"), idea: f("#st-idea"), tone: f("#st-tone"), episodes: f("#st-eps"), perWeek: f("#st-week"), hour: f("#st-hour"), words: f("#st-words"), interactive: root.querySelector("#st-vote").checked, auto: root.querySelector("#st-auto").checked, video: { on: root.querySelector("#st-video").checked } });
        toast("Đã lập dàn ý, xem rồi bấm Bắt đầu"); break;
      }
      case "st-start": await api("PATCH", `/api/fbgraph/series/${pid}`, { status: "running" }); toast("Truyện đã chạy, app sẽ viết tập 1 trong vài phút"); break;
      case "st-pause": await api("PATCH", `/api/fbgraph/series/${pid}`, { status: "paused" }); break;
      case "st-write": toast("AI đang viết tập mới…"); await api("POST", `/api/fbgraph/series/${pid}/write`); toast("Đã viết xong tập mới"); break;
      case "bk-batch": {
        const f = (x) => root.querySelector(x).value;
        toast("AI đang nghĩ cốt truyện, khoảng 30–60 giây…");
        const r = await api("POST", "/api/storybank/batch", { count: f("#bk-count"), formatId: f("#bk-format"), words: f("#bk-words"), genre: f("#bk-genre"), idea: f("#bk-idea") });
        toast(`Đã thêm ${r.length} truyện, AI đang viết ở nền`); break;
      }
      case "bk-choose": await api("POST", `/api/storybank/stories/${pid}/choose`, { formatId: root.querySelector(`[data-fg-sel="${pid}"]`)?.value }); toast("Đã đưa vào hàng dựng video"); break;
      case "bk-unchoose": await api("POST", `/api/storybank/stories/${pid}/unchoose`); break;
      case "bk-approve": { if (!confirm("Duyệt truyện này? App sẽ lên lịch: YouTube và Facebook tự đăng đúng giờ, TikTok vào danh sách để bạn tự đăng.")) return; await api("POST", `/api/storybank/stories/${pid}/approve`); toast("Đã lên lịch đăng"); break; }
      case "bk-retry": await api("POST", `/api/storybank/stories/${pid}/retry`); break;
      case "bk-del": if (!confirm("Xoá truyện này khỏi kho? Bài đã hẹn giờ trên Facebook chưa đăng cũng bị huỷ.")) return; await api("DELETE", `/api/storybank/stories/${pid}`); break;
      case "bk-ttcap": { const x = BANK?.tiktok.find((y) => y.sid === pid && y.key === b.dataset.key); await navigator.clipboard.writeText(x?.caption || "").catch(() => {}); toast("Đã chép chú thích TikTok"); return; }
      case "bk-ttdone": await api("POST", `/api/storybank/stories/${pid}/manual`, { key: b.dataset.key }); toast("Đã đánh dấu"); break;
      case "st-ok": await api("POST", `/api/fbgraph/series/${pid}/eps/${b.dataset.n}/approve`); toast("Đã duyệt: video sẽ lên YouTube/Facebook đúng giờ"); break;
      case "st-rr": await api("POST", `/api/fbgraph/series/${pid}/eps/${b.dataset.n}/rerender`); toast("Đang dựng lại video…"); break;
      case "st-tt": { const e = SERIES.find((x) => x.id === pid)?.eps.find((x) => x.n === Number(b.dataset.n)); await navigator.clipboard.writeText(e?.captions?.tiktok || "").catch(() => {}); toast("Đã chép chú thích TikTok"); return; }
      case "st-replan": if (!confirm("Lập lại dàn ý cho các tập chưa viết?")) return; await api("POST", `/api/fbgraph/series/${pid}/replan`); break;
      case "st-del": if (!confirm("Xoá truyện này? Các bài đã đăng trên Facebook vẫn giữ nguyên.")) return; await api("DELETE", `/api/fbgraph/series/${pid}`); break;
      case "hk-save": case "hk-off": {
        const g = (k) => root.querySelector(`[data-hk="${k}"][data-id="${pid}"]`);
        const hookVideo = k === "hk-off" ? null : { clipDir: g("clipDir").value, musicDir: g("musicDir").value, seconds: g("seconds").value, brand: g("brand").checked };
        await api("PATCH", `/api/fbgraph/pages/${pid}/brain`, { hookVideo }); toast(hookVideo ? "Đã lưu mẫu video hook" : "Đã tắt mẫu video hook"); break;
      }
      case "hk-test": {
        const hook = root.querySelector(`[data-hk="test"][data-id="${pid}"]`).value;
        if (!hook.trim()) { toast("Nhập câu hook để dựng thử"); return; }
        toast("Đang dựng video thử, khoảng 10–30 giây…");
        hookPrev[pid] = { ...(await api("POST", `/api/fbgraph/pages/${pid}/hook-video`, { hook, preview: true })), script: hook }; toast("Đã dựng xong bản thử"); break;
      }
      case "hk-post": {
        const post = S.posts.find((x) => x.id === pid);
        toast("Đang dựng video hook cho bài, khoảng 10–30 giây…");
        await api("POST", `/api/fbgraph/pages/${post.pageIds[0]}/hook-video`, { postId: pid }); toast("Đã gắn video, bài chuyển thành Reels"); break;
      }
      case "br-ref-run": toast("AI đang đọc bài nổi bật của các page tham khảo, khoảng 20–40 giây…"); await api("POST", `/api/fbgraph/pages/${pid}/brain/ref-analyze`); toast("Đã phân tích xong"); break;
      case "br-learn": toast("Bộ não đang chấm các bài và cập nhật sổ tay, khoảng 20–40 giây…"); { const r = await api("POST", `/api/fbgraph/pages/${pid}/brain/learn`); toast(r.playbook?.error || r.playbook?.note || `Sổ tay có ${r.playbook?.rules.length || 0} quy tắc`); } break;
      case "br-rule-del": if (!confirm("Xoá quy tắc này khỏi sổ tay? Bộ não sẽ không học lại quy tắc này.")) return; await api("POST", `/api/fbgraph/pages/${pid}/brain/rules/remove`, { text: b.dataset.text }); toast("Đã xoá quy tắc"); break;
      case "br-run": { const r = await api("POST", `/api/fbgraph/pages/${pid}/brain/run`); toast(r.log?.[0]?.text || "Bộ não đã chạy xong"); break; }
      case "gr-make": toast("AI đang phân tích Page, khoảng 20–40 giây…"); await api("POST", `/api/fbgraph/pages/${insPage}/growth`, { refresh: true }); break;
      case "gr-run": { const r = await api("POST", `/api/fbgraph/pages/${insPage}/growth/${pid}/run`); toast(r.drafts.length ? `Đã tạo ${r.drafts.length} bài nháp, xem ở Chờ duyệt` : "Đã đánh dấu xong"); break; }
      case "gr-done": await api("PATCH", `/api/fbgraph/pages/${insPage}/growth/${pid}`, { done: b.dataset.done !== "1" }); break;
      case "gr-inbox": window.__app.goto("inbox", "comment"); return;
      case "gr-plan": sub = "schedule"; editing = null; await render(); document.querySelector("#fg-root details:not([open]) summary")?.click(); return;
      default: return;
    }
    await render();
  });
}

async function onChange(e) {
  const el = e.target, root = $("#fg-root"), k = el.dataset.fg, pid = el.dataset.id;
  try {
    if (el.id === "fg-file") {
      for (const f of el.files) {
        const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
        const { url } = await api("POST", "/api/media/upload", { dataUrl });
        media.push({ url, type: f.type === "video/mp4" ? "video" : "photo" });
      }
      el.value = ""; drawMedia(root); return;
    }
    if (k === "mode") { await api("PATCH", `/api/fbgraph/pages/${pid}`, { mode: el.value }); toast("Đã đổi chế độ"); }
    else if (k === "voice") { await api("PATCH", `/api/fbgraph/pages/${pid}`, { voice: el.value }); toast("Đã lưu giọng văn"); }
    else if (k === "ins-page") { insPage = el.value; render(); }
    else if (k === "pn-text") await api("PATCH", `/api/fbgraph/personal/${pid}`, { text: el.value });
    else if (k === "br-ref") {
      const ids = [...root.querySelectorAll(`input[data-fg="br-ref"][data-id="${pid}"]:checked`)].map((x) => x.value);
      if (ids.length > 5) { el.checked = false; toast("Tối đa 5 page tham khảo"); return; }
      await api("PATCH", `/api/fbgraph/pages/${pid}/brain`, { refRivals: ids }); toast("Đã lưu"); render();
    }
    else if (k === "br") {
      const v = el.type === "checkbox" ? el.checked : el.value;
      if (el.name === "autoPublish" && v && !confirm("Bật TỰ ĐĂNG: bài bộ não soạn sẽ được đăng lên Page đúng giờ mà KHÔNG chờ bạn duyệt (Reels chỉ tự đăng khi đã bật Mẫu video hook, không thì chờ bạn gắn video). Bật?")) { el.checked = false; return; }
      if (el.name === "enabled" && v && !confirm("Bật bộ não cho Page này? Mỗi giờ nó sẽ kiểm tra, soạn bài cho 7 ngày tới và cập nhật số liệu.")) { el.checked = false; return; }
      const r = await api("PATCH", `/api/fbgraph/pages/${pid}/brain`, { [el.name]: v }); toast("Đã lưu"); if (el.name === "enabled" || el.name === "niche" || el.name === "followStage") render();
      void r;
    }
    else if (k === "bk-set") {
      const v = el.type === "checkbox" ? el.checked : el.value;
      if (el.name === "auto" && v && !confirm("Dựng xong tự lên lịch đăng YouTube/Facebook, không chờ bạn duyệt. Bật?")) { el.checked = false; return; }
      await api("PATCH", "/api/storybank/settings", { [el.name]: v }); toast("Đã lưu");
    }
    else if (k === "st") {
      const v = el.type === "checkbox" ? el.checked : el.value;
      if (el.name === "auto" && v && !confirm("Tự đăng: tập mới viết xong sẽ lên lịch đăng luôn, không chờ duyệt. Bật?")) { el.checked = false; return; }
      const body = el.name.startsWith("v.") ? { video: { [el.name.slice(2)]: v } } : { [el.name]: v };
      await api("PATCH", `/api/fbgraph/series/${pid}`, body); toast("Đã lưu");
    }
    else if (k === "pn-when") { await api("PATCH", `/api/fbgraph/personal/${pid}`, { remindAt: fromInput(el.value) }); render(); }
  } catch (err) { toast(err.message, "bad"); }
}

const root0 = $("#fg-root");
if (root0) { root0.addEventListener("click", onClick); root0.addEventListener("change", onChange); }
// Link cũ "#fbgraph" do app.js mở (URL riêng cho từng mục).

/* Nhắc giờ đăng nick cá nhân: kiểm tra mỗi phút, báo bằng thông báo trình duyệt + toast. */
const told = new Set();
async function remind() {
  try {
    const s = await api("GET", "/api/fbgraph");
    for (const x of s.personal) {
      if (x.status !== "draft" || !x.remindAt || Date.parse(x.remindAt) > Date.now() || told.has(x.id)) continue;
      told.add(x.id);
      toast(`Đến giờ đăng nick cá nhân: "${x.text.slice(0, 50)}…" — mở Fanpage (API) → Nick cá nhân`);
      if ("Notification" in window && Notification.permission === "granted") new Notification("Đến giờ đăng bài", { body: x.text.slice(0, 120) });
    }
  } catch {}
}
if ("Notification" in window && Notification.permission === "default") document.addEventListener("click", () => Notification.requestPermission().catch(() => {}), { once: true });
setInterval(remind, 60_000);
setTimeout(remind, 5000);
window.addEventListener("accchange", () => { if ($(".tab.active[data-tab='fbgraph']")) { editing = null; render(); } });
window.__fbgraph = { render, onTab(tab) { if (tab === "fbgraph") render(); }, openSub(s) { sub = HIDDEN_SUBS.has(s) ? "connect" : s; editing = null; }, sub: () => sub, title: () => `Fanpage · ${SUB_LABEL[sub] || ""}` };
