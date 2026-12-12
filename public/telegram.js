/* Kết nối Telegram: thêm bot (token @BotFather) hoặc tài khoản cá nhân (số điện thoại + mã),
   và chọn AI được làm gì trong nhóm Telegram. Tin nhắn hiện ở mục Tin nhắn / Nhóm Telegram. */
const { $, api, esc, toast, goto } = window.__app;

const DESC = {
  doc: "AI không soạn, không gửi gì trong nhóm. Tin nhóm vẫn hiện ở Nhóm Telegram để bạn đọc.",
  duyet: "AI soạn sẵn câu trả lời cho tin nhóm. Bạn xem ở Chờ duyệt, bấm duyệt mới gửi.",
  "tu-dong": "AI tự trả lời tin nhóm, không chờ bạn. Chỉ chạy khi chế độ chung (thanh trên) là \"AI tự làm\".",
};
let tab = "user";
let login = null; // { loginId, needPassword, hint, via }

function accList(s) {
  if (!s.accounts.length) return `<div class="empty">Chưa kết nối Telegram nào.</div>`;
  return `<ul class="tg-accs">${s.accounts.map((a) => `<li>
    <b>${esc(a.label)}</b>
    <span class="pill">${a.mode === "bot" ? "Bot" : "Cá nhân"}${a.username ? ` · @${esc(a.username)}` : ""}</span>
    <span class="pill ${a.live === "trực tuyến" ? "ok" : a.error ? "bad" : ""}">${esc(a.live || (a.error ? "lỗi" : "chưa kết nối"))}</span>
    <button class="sm" data-tg="refresh" data-id="${a.id}">Kết nối lại</button>
    <button class="sm ghost" data-tg="del" data-id="${a.id}" data-label="${esc(a.label)}">Xoá</button>
    ${a.error ? `<div class="err">${esc(a.error)}</div>` : ""}
  </li>`).join("")}</ul>`;
}

function userForm() {
  if (login?.needPassword) return `<div class="tg-form">
    <p>Tài khoản bật xác minh 2 bước. Nhập mật khẩu Telegram của bạn${login.hint ? ` (gợi ý: <b>${esc(login.hint)}</b>)` : ""}. App dùng một lần để đăng nhập, không lưu lại.</p>
    <label class="field"><span>Mật khẩu 2 lớp</span><input id="tg-pw" type="password" autocomplete="current-password"></label>
    <div class="row"><button class="primary" data-tg="pw">Đăng nhập</button><button class="ghost" data-tg="cancel">Huỷ</button></div></div>`;
  if (login) return `<div class="tg-form">
    <p>Telegram đã gửi mã ${login.via === "app" ? "vào app Telegram (tin từ tài khoản <b>Telegram</b>)" : "qua SMS"}.</p>
    <label class="field"><span>Mã đăng nhập</span><input id="tg-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
    <div class="row"><button class="primary" data-tg="code">Xác nhận</button><button class="ghost" data-tg="cancel">Huỷ</button></div></div>`;
  return `<div class="tg-form">
    <ol>
      <li>Mở <a href="https://my.telegram.org/apps" target="_blank" rel="noopener">my.telegram.org/apps</a>, đăng nhập bằng số điện thoại, tạo một app bất kỳ.</li>
      <li>Chép <b>api_id</b> và <b>api_hash</b> vào đây, nhập số điện thoại rồi bấm Gửi mã.</li>
    </ol>
    <div class="row">
      <label class="field"><span>api_id</span><input id="tg-apiid" inputmode="numeric" autocomplete="off"></label>
      <label class="field" style="flex:1"><span>api_hash</span><input id="tg-apihash" autocomplete="off" spellcheck="false"></label>
    </div>
    <label class="field"><span>Số điện thoại</span><input id="tg-phone" type="tel" placeholder="+84901234567" autocomplete="tel"></label>
    <label class="field"><span>Tên hiển thị trong app (tuỳ chọn)</span><input id="tg-label" autocomplete="off"></label>
    <button class="primary" data-tg="start">Gửi mã</button>
    <p class="hint">Đọc được mọi chat riêng và nhóm của tài khoản, trả lời như chính bạn. Phiên đăng nhập lưu trong data/db.json trên máy này. Telegram có thể giới hạn tài khoản nếu nhắn dồn dập hoặc bị báo spam. Kênh (channel) không được đưa vào hộp thư.</p>
  </div>`;
}

function botForm() {
  return `<div class="tg-form">
    <ol>
      <li>Nhắn <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a> lệnh <code>/newbot</code>, đặt tên, chép token.</li>
      <li>Muốn bot đọc hết tin nhóm: ở @BotFather gõ <code>/setprivacy</code> → chọn bot → <b>Disable</b>, rồi thêm bot vào nhóm.</li>
    </ol>
    <label class="field"><span>Token bot</span><input id="tg-token" placeholder="123456789:AAE…" autocomplete="off" spellcheck="false"></label>
    <label class="field"><span>Tên hiển thị trong app (tuỳ chọn)</span><input id="tg-blabel" autocomplete="off"></label>
    <button class="primary" data-tg="bot">Thêm bot</button>
    <p class="hint">Bot chỉ thấy tin người ta nhắn cho bot và tin trong nhóm có bot. Bot không nhắn trước cho người chưa từng nhắn nó.</p>
  </div>`;
}

async function render() {
  const root = $("#tg-root");
  if (!root) return;
  let s;
  try { s = await api("GET", "/api/telegram"); } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  root.innerHTML = `
    <p class="muted">Tin Telegram về chung hộp thư: <a href="#" data-tg="msgs">Tin nhắn</a> (chat riêng) và <a href="#" data-tg="groups">Nhóm Telegram</a>. AI gợi ý trả lời giống Zalo/Messenger.</p>
    <section class="card za-card"><h3>Đã kết nối</h3>${accList(s)}</section>
    <section class="card za-card">
      <h3>Thêm kết nối</h3>
      <div class="tg-tabs" role="tablist">
        <button class="sm ${tab === "user" ? "primary" : "ghost"}" data-tg-tab="user" role="tab" aria-selected="${tab === "user"}">Tài khoản cá nhân</button>
        <button class="sm ${tab === "bot" ? "primary" : "ghost"}" data-tg-tab="bot" role="tab" aria-selected="${tab === "bot"}">Bot Telegram</button>
      </div>
      ${tab === "user" ? userForm() : botForm()}
    </section>
    <section class="card za-card">
      <h3>AI trong nhóm Telegram <span class="muted">· ${s.counts.group} tin</span></h3>
      <div class="sw-opts" role="radiogroup" aria-label="AI trong nhóm Telegram">
        ${s.modes.map((m) => `<label class="sw-opt ${m.id === s.groupMode ? "on" : ""}"><input type="radio" name="tg-group" value="${m.id}" ${m.id === s.groupMode ? "checked" : ""}><b>${esc(m.label)}${m.id === "doc" ? ` <em class="sw-rec">Mặc định</em>` : ""}</b><span class="muted">${DESC[m.id]}</span></label>`).join("")}
      </div>
      <p class="muted">Chat riêng theo <b>chế độ chung</b> ở thanh trên cùng.</p>
    </section>`;
}

async function onClick(e) {
  const t = e.target.closest("[data-tg-tab]");
  if (t) { tab = t.dataset.tgTab; return render(); }
  const b = e.target.closest("[data-tg]");
  if (!b) return;
  const act = b.dataset.tg;
  if (act === "msgs" || act === "groups") { e.preventDefault(); return goto("inbox", act === "msgs" ? "message" : "group"); }
  if (act === "cancel") { login = null; return render(); }
  const v = (sel) => ($(sel)?.value || "").trim();
  b.disabled = true;
  try {
    if (act === "start") {
      const r = await api("POST", "/api/telegram/login/start", { apiId: v("#tg-apiid"), apiHash: v("#tg-apihash"), phone: v("#tg-phone"), label: v("#tg-label") });
      login = { loginId: r.loginId, via: r.via };
    } else if (act === "code") {
      const r = await api("POST", "/api/telegram/login/code", { loginId: login.loginId, code: v("#tg-code") });
      if (r.needPassword) login = { ...login, needPassword: true, hint: r.hint };
      else { login = null; toast(`Đã kết nối ${r.account.label}`, "ok"); }
    } else if (act === "pw") {
      const r = await api("POST", "/api/telegram/login/password", { loginId: login.loginId, password: $("#tg-pw")?.value || "" });
      login = null; toast(`Đã kết nối ${r.account.label}`, "ok");
    } else if (act === "bot") {
      const r = await api("POST", "/api/telegram/bot", { token: v("#tg-token"), label: v("#tg-blabel") });
      toast(`Đã thêm ${r.label}`, "ok");
    } else if (act === "refresh") {
      const r = await api("POST", `/api/inbox/refresh/${b.dataset.id}`);
      toast(r.note || "Đã kết nối lại", "ok");
    } else if (act === "del") {
      if (!confirm(`Xoá kết nối ${b.dataset.label}? Tin đã nhận vẫn giữ trong hộp thư.`)) return;
      await api("DELETE", `/api/accounts/${b.dataset.id}`);
      toast("Đã xoá", "ok");
    }
    await render();
    if (act === "code" || act === "pw" || act === "bot") setTimeout(render, 4000); // chờ kết nối xong để hiện "trực tuyến"
  } catch (err) { toast(err.message, "bad"); } finally { b.disabled = false; }
}

async function onChange(e) {
  if (e.target.name !== "tg-group") return;
  const mode = e.target.value;
  if (mode === "tu-dong" && !confirm("AI sẽ tự trả lời tin trong các nhóm Telegram mà không chờ bạn duyệt (khi chế độ chung là \"AI tự làm\"). Bật?")) return render();
  try {
    const r = await api("PATCH", "/api/telegram", { groupMode: mode });
    toast(`Nhóm Telegram: ${r.modes.find((m) => m.id === r.groupMode)?.label}${r.cleared ? ` · đã dọn ${r.cleared} nháp` : ""}`, "ok");
    window.__queue?.load?.();
  } catch (err) { toast(err.message, "bad"); }
  render();
}

const root = $("#tg-root");
if (root) { root.onclick = onClick; root.onchange = onChange; root.onkeydown = (e) => { if (e.key === "Enter" && e.target.matches("input")) e.target.closest(".tg-form")?.querySelector("button.primary")?.click(); }; }
window.__telegram = { onTab(t) { if (t === "telegram") render(); } };
