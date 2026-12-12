/* Cài đặt từng bước: dẫn người mới (không rành công nghệ) đi hết phần chuẩn bị, mỗi bước một việc. */
const { state, $, api, esc, toast, loadAll, goto } = window.__app;

const STEPS = [
  { id: "hello", name: "Bắt đầu" },
  { id: "biz", name: "Bạn bán gì" },
  { id: "ai", name: "Kết nối AI" },
  { id: "ext", name: "Cài tiện ích Chrome" },
  { id: "acc", name: "Thêm tài khoản" },
  { id: "mode", name: "Cách AI làm việc" },
  { id: "done", name: "Xong" },
].filter((s) => !(document.body.dataset.edition === "sale" && s.id === "mode")); // bản sale: luôn tự tay
let step = 0, st = null, poll = null, loginId = null;
const ico = (n) => `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-${n}"/></svg>`;
const tick = (ok) => (ok ? `<span class="sw-ok">${ico("tick")} Xong</span>` : `<span class="sw-todo">Chưa xong</span>`);

async function refresh() { try { st = await api("GET", "/api/setup"); } catch { st = st || {}; } }

function shell(body, { next = "Tiếp tục", nextOk = true } = {}) {
  const s = STEPS[step];
  const canSkip = step > 0 && step < STEPS.length - 1;
  return `<div class="sw-card" role="dialog" aria-modal="true" aria-labelledby="sw-title">
    <div class="sw-top">
      <ol class="sw-steps">${STEPS.map((x, i) => `<li class="${i === step ? "on" : i < step ? "past" : ""}"><span>${i + 1}</span><em>${x.name}</em></li>`).join("")}</ol>
      <button class="ghost sm" data-sw="skip-all" title="Không hiện lại bước cài đặt nữa">Bỏ qua cài đặt</button>
      <button class="ghost sm icon-btn" data-sw="close" aria-label="Đóng" title="Đóng, làm tiếp sau">${ico("x")}</button>
    </div>
    <div class="sw-body"><h2 id="sw-title">${s.name}</h2>${body}</div>
    <div class="sw-foot">
      ${step > 0 ? `<button class="ghost" data-sw="back">Quay lại</button>` : `<span></span>`}
      <div class="spacer"></div>
      ${canSkip ? `<button class="ghost" data-sw="skip">Bỏ qua bước này</button>` : ""}
      <button class="primary" data-sw="next" ${nextOk ? "" : "disabled"}>${next}</button>
    </div>
  </div>`;
}

/* ------------------------------- các bước ------------------------------- */

const VIEWS = {
  hello: async () => shell(`
    <p class="sw-lead">Tool này giúp bạn bán hàng trên Facebook và Zalo: tự tìm bài trong các nhóm để bình luận, soạn câu trả lời cho khách, đăng bài theo lịch. Bạn chỉ cần xem và bấm duyệt.</p>
    <ul class="sw-list">
      <li>${ico("clock")} Mất khoảng <b>10 phút</b>, làm một lần.</li>
      <li>${ico("lock")} Mật khẩu của bạn <b>không</b> được lưu. Mọi thứ nằm trên máy này.</li>
      <li>${ico("check")} Mặc định AI chỉ soạn nháp, <b>bạn duyệt rồi mới gửi</b>.</li>
    </ul>
    <p class="muted">Đang dở chừng có thể đóng lại, lúc nào cũng mở lại được bằng nút <b>Cài đặt từng bước</b> trong trang Cài đặt.</p>
    <p class="muted">Đã quen dùng rồi? Bấm <b>Bỏ qua cài đặt</b> ở góc trên, bước này sẽ không tự hiện nữa.</p>`, { next: "Bắt đầu" }),

  biz: async () => {
    const b = await api("GET", "/api/business").catch(() => ({}));
    return shell(`
      <p class="sw-lead">Kể cho AI biết bạn bán gì, để nó viết bình luận và trả lời khách đúng ý bạn. Viết như đang kể cho một người bạn.</p>
      <label class="field"><span>Tên cửa hàng / thương hiệu</span><input id="sw-name" value="${esc(b.name)}" placeholder="VD: Tiệm bánh Mây"></label>
      <label class="field"><span>Bạn bán gì? Giá khoảng bao nhiêu?</span><textarea id="sw-products" rows="3" placeholder="VD: Bánh kem sinh nhật, bánh bông lan trứng muối. Giá từ 150k đến 500k. Giao trong nội thành Đà Nẵng.">${esc(b.products)}</textarea></label>
      <label class="field"><span>Khách của bạn là ai?</span><input id="sw-audience" value="${esc(b.audience)}" placeholder="VD: Mẹ bỉm sữa, dân văn phòng muốn đặt bánh sinh nhật"></label>
      <label class="field"><span>Giọng nói chuyện</span><select id="sw-tone">${["Thân thiện, gần gũi (xưng mình, gọi bạn)", "Lễ phép (xưng em, gọi anh/chị)", "Chuyên nghiệp, ngắn gọn", "Vui vẻ, hài hước"].map((t) => `<option ${t === b.tone ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="field"><span>Điều AI không được nói (không bắt buộc)</span><input id="sw-avoid" value="${esc(b.avoid)}" placeholder="VD: Không hứa giảm giá, không nói xấu đối thủ"></label>`, { next: "Lưu và tiếp tục" });
  },

  ai: async () => {
    const p = state.settings?.aiProvider || "openai";
    const card = (id, title, desc) => `<label class="sw-opt ${p === id ? "on" : ""}"><input type="radio" name="sw-ai" value="${id}" ${p === id ? "checked" : ""}><b>${title}</b><span class="muted">${desc}</span></label>`;
    return shell(`
      <p class="sw-lead">AI là phần "bộ não" viết chữ. Chọn một cách, cách nào bạn đang có sẵn thì chọn cách đó.</p>
      <div class="sw-opts">
        ${card("claude", "Tài khoản Claude", "Nếu máy đã cài và đăng nhập Claude Code. Không cần mua thêm gì.")}
        ${card("codex", "Tài khoản ChatGPT", "Nếu máy đã cài và đăng nhập Codex bằng ChatGPT.")}
        ${card("openai", "Mã OpenAI (API key)", "Mua trên platform.openai.com, trả theo lượng dùng.")}
      </div>
      <div id="sw-ai-key" ${p === "openai" ? "" : "hidden"}><label class="field"><span>Dán mã OpenAI (bắt đầu bằng sk-)</span><input id="sw-key" type="password" autocomplete="off" placeholder="${st?.ai?.ready ? "Đã có mã — để trống nếu giữ nguyên" : "sk-..."}"></label></div>
      <div class="sw-row"><button data-sw="ai-test">${ico("spark")} Lưu và thử AI</button><span id="sw-ai-res" class="muted"></span></div>
      <p class="muted">Chưa có cách nào? Bỏ qua bước này, tool vẫn chạy nhưng AI chưa viết được. Nhờ người rành máy cài giúp sau cũng được.</p>`);
  },

  ext: async () => shell(`
    <p class="sw-lead">Tiện ích (extension) giúp tool dùng chính Facebook, Zalo bạn đang đăng nhập trên Chrome. Làm theo 5 bước:</p>
    <ol class="sw-how">
      <li><a class="btn sm" href="/socialai-extension.zip" download>${ico("download")} Tải tiện ích về máy</a></li>
      <li>Mở thư mục <b>Tải về (Downloads)</b>, nhấn đúp vào file <code>socialai-extension.zip</code> để giải nén. Sẽ có một thư mục cùng tên.</li>
      <li>Trong Chrome, gõ vào ô địa chỉ: <code id="sw-ext-url">chrome://extensions</code> <button class="sm ghost" data-sw="copy-ext">Chép</button> rồi nhấn Enter.</li>
      <li>Bật công tắc <b>Chế độ dành cho nhà phát triển</b> ở góc trên bên phải.</li>
      <li>Bấm <b>Tải tiện ích đã giải nén</b>, chọn thư mục vừa giải nén ở bước 2.</li>
    </ol>
    <div class="sw-status" id="sw-ext-st">${st?.extension ? `${ico("tick")} Đã thấy tiện ích, kết nối tốt!` : `<span class="spin"></span> Đang chờ tiện ích kết nối… (cài xong thì tự hiện dấu xong ở đây)`}</div>`),

  acc: async () => {
    await loadAll();
    const accs = state.accounts || [];
    const ST = { ok: ["ok", "Hoạt động tốt"], bad: ["bad", "Cần đăng nhập lại"], blocked: ["warn", "Đang bị chặn tạm"] };
    return shell(`
      <p class="sw-lead">Thêm tài khoản Facebook hoặc Zalo mà tool sẽ dùng. Facebook: một cửa sổ trình duyệt mở ra, bạn đăng nhập như bình thường rồi quay lại đây. Zalo: mã QR hiện ngay dưới đây, quét bằng app Zalo trên điện thoại.</p>
      <div class="sw-row">
        <button data-sw="login" data-p="facebook">${ico("user")} Đăng nhập Facebook</button>
        <button data-sw="login" data-p="zalo">${ico("phone")} Đăng nhập Zalo (quét mã QR)</button>
      </div>
      <div class="sw-qr" id="sw-qr" hidden><div class="qr-img" id="sw-qr-img"></div><ol><li>Mở app Zalo trên điện thoại</li><li>Bấm biểu tượng quét mã (góc trên bên phải)</li><li>Quét mã bên cạnh rồi bấm Đăng nhập</li></ol></div>
      <div class="sw-status" id="sw-login-st" hidden></div>
      <p class="muted">Đã cài tiện ích và đang đăng nhập Facebook/Zalo trên Chrome? Bấm biểu tượng tiện ích DANGKHOAGMS trên Chrome rồi bấm <b>Đồng bộ</b> là xong.</p>
      <h3>Tài khoản đã có (${accs.length})</h3>
      ${accs.length ? `<ul class="sw-accs">${accs.map((a) => { const [c, l] = ST[a.status] || ["", "Chưa kiểm tra"]; return `<li><b>${esc(a.label)}</b><span class="muted">${esc(a.platform)}</span><span class="pill ${c}">${l}</span></li>`; }).join("")}</ul>` : `<div class="empty">Chưa có tài khoản nào.</div>`}`);
  },

  mode: async () => {
    const cur = st?.mode || "duyet";
    const card = (id, title, desc, rec) => `<label class="sw-opt ${cur === id ? "on" : ""}"><input type="radio" name="sw-mode" value="${id}" ${cur === id ? "checked" : ""}><b>${title}${rec ? ` <em class="sw-rec">Nên chọn</em>` : ""}</b><span class="muted">${desc}</span></label>`;
    return shell(`
      <p class="sw-lead">Bạn muốn AI tự làm tới đâu? Đổi lại lúc nào cũng được, ở thanh trên cùng.</p>
      <div class="sw-opts">
        ${card("duyet", "AI soạn, tôi duyệt", "AI viết sẵn bình luận và câu trả lời. Bạn đọc, sửa nếu cần, bấm duyệt thì tool mới gửi. An toàn nhất cho người mới.", true)}
        ${card("tay", "Tôi tự làm", "AI không soạn gì. Bạn tự viết và tự gửi.")}
        ${card("tu-dong", "AI tự làm", "AI tự viết và tự gửi, không chờ bạn. Mọi việc vẫn được ghi lại ở Lịch sử hoạt động để bạn xem lại.")}
      </div>`, { next: "Lưu và tiếp tục" });
  },

  done: async () => {
    await refresh();
    const items = [
      ["Bạn bán gì", st.business], ["Kết nối AI", st.ai?.ready !== false], ["Tiện ích Chrome", st.extension],
      ["Tài khoản hoạt động", st.accounts?.ok > 0],
    ];
    return shell(`
      <p class="sw-lead">Xong rồi! Đây là tình trạng hiện tại:</p>
      <ul class="sw-check">${items.map(([n, ok]) => `<li><span>${n}</span>${tick(ok)}</li>`).join("")}</ul>
      <h3>Mỗi ngày bạn chỉ cần</h3>
      <ol class="sw-how">
        <li>Mở tool, vào <b>Chờ duyệt</b>: đọc các bản nháp AI soạn, bấm <b>Duyệt</b> hoặc <b>Bỏ</b>.</li>
        <li>Muốn biết tool đã làm gì: vào <b>Lịch sử hoạt động</b>.</li>
        <li>Muốn tự động bình luận trong nhóm: vào <b>Tự bình luận group</b>, bấm <b>Chiến dịch mới</b>.</li>
      </ol>`, { next: "Vào Tổng quan" });
  },
};

/* ------------------------------- điều khiển ------------------------------- */

async function show() {
  clearInterval(poll);
  cancelQr();
  let host = $("#setup-host");
  if (!host) { host = Object.assign(document.createElement("div"), { id: "setup-host", className: "sw-host" }); document.body.append(host); }
  host.hidden = false;
  host.innerHTML = await VIEWS[STEPS[step].id]();
  host.querySelector("[data-sw=next]")?.focus();
  if (STEPS[step].id === "ext" && !st?.extension) {
    poll = setInterval(async () => {
      await refresh();
      const el = $("#sw-ext-st");
      if (st.extension && el) { el.innerHTML = `${ico("tick")} Đã thấy tiện ích, kết nối tốt!`; clearInterval(poll); }
    }, 3000);
  }
}
function close() { clearInterval(poll); cancelQr(); const h = $("#setup-host"); if (h) h.hidden = true; }

/* Zalo: mã QR hiện ngay trong bước, quét xong thêm tài khoản; quét tiếp được nick khác. */
let qrSid = "";
function cancelQr() { if (qrSid) api("POST", `/api/zalo/qr/${qrSid}/cancel`).catch(() => {}); qrSid = ""; }
async function zaloQr() {
  clearInterval(poll);
  cancelQr();
  const box = $("#sw-qr"), img = $("#sw-qr-img"), el = $("#sw-login-st");
  box.hidden = false; el.hidden = false;
  img.innerHTML = `<span class="spin"></span>`; img.dataset.src = "";
  el.innerHTML = `<span class="spin"></span> Đang tạo mã QR…`;
  try { qrSid = (await api("POST", "/api/zalo/qr", {})).id; }
  catch (err) { box.hidden = true; el.innerHTML = `<span class="sw-bad">Chưa được: ${esc(err.message)}</span>`; return; }
  const sid = qrSid;
  poll = setInterval(async () => {
    if (!$("#sw-qr")) { clearInterval(poll); cancelQr(); return; }
    const x = await api("GET", `/api/zalo/qr/${sid}`).catch(() => null);
    if (!x || sid !== qrSid) return;
    if (x.status === "qr") {
      if (img.dataset.src !== x.qr) { img.dataset.src = x.qr; img.innerHTML = `<img src="${esc(x.qr)}" alt="Mã QR Zalo" width="180" height="180">`; }
      el.textContent = "Quét mã bằng app Zalo trên điện thoại. Mã hết hạn sau khoảng 1–2 phút.";
    } else if (x.status === "scanned" || x.status === "saving") {
      img.dataset.src = "";
      img.innerHTML = x.avatar ? `<img class="qr-ava" src="${esc(x.avatar)}" alt="">` : `<span class="spin"></span>`;
      el.innerHTML = `<span class="spin"></span> ${x.status === "saving" ? "Đang lưu tài khoản…" : `Đã quét: ${esc(x.name || "Zalo")} — bấm Đăng nhập trên điện thoại`}`;
    } else {
      clearInterval(poll); qrSid = "";
      if (x.status === "done") { toast(x.updated ? `Đã cập nhật phiên cho ${x.name || "tài khoản có sẵn"}` : `Đã thêm ${x.name || "tài khoản Zalo"}`, "ok"); await show(); return; }
      box.hidden = true;
      el.innerHTML = `<span class="sw-bad">${x.status === "expired" ? "Mã QR đã hết hạn." : x.status === "declined" ? "Bạn đã từ chối đăng nhập trên điện thoại." : `Chưa đăng nhập được: ${esc(x.message || x.status)}`} Bấm lại để lấy mã mới.</span>`;
    }
  }, 1500);
}

async function saveStep() {
  const id = STEPS[step].id;
  if (id === "biz") {
    const v = (s) => $(s).value.trim();
    if (!v("#sw-products")) { toast("Hãy viết vài dòng bạn bán gì để AI hiểu", "bad"); return false; }
    await api("PATCH", "/api/business", { name: v("#sw-name"), products: v("#sw-products"), audience: v("#sw-audience"), tone: $("#sw-tone").value, avoid: v("#sw-avoid") });
  }
  if (id === "mode") await api("POST", "/api/cham-soc", { mode: document.querySelector("[name=sw-mode]:checked")?.value || "duyet" });
  return true;
}

async function onClick(e) {
  const b = e.target.closest("[data-sw]");
  if (!b) return;
  const a = b.dataset.sw;
  try {
    if (a === "close") return close();
    if (a === "skip-all") {
      await api("POST", "/api/setup/done", { skipped: true });
      close();
      toast("Đã bỏ qua. Muốn cài lại thì bấm Cài đặt từng bước trong trang Cài đặt.", "ok");
      return;
    }
    if (a === "back") { step--; return show(); }
    if (a === "skip") { step++; return show(); }
    if (a === "next") {
      b.disabled = true;
      if (!(await saveStep())) { b.disabled = false; return; }
      if (STEPS[step].id === "done") { await api("POST", "/api/setup/done"); close(); toast("Đã cài đặt xong. Chúc bạn bán đắt!", "ok"); goto("overview"); return; }
      step++; await refresh(); return show();
    }
    if (a === "copy-ext") { await navigator.clipboard.writeText("chrome://extensions"); toast("Đã chép, dán vào ô địa chỉ Chrome", "ok"); }
    if (a === "ai-test") {
      const provider = document.querySelector("[name=sw-ai]:checked")?.value || "openai";
      const key = $("#sw-key")?.value.trim();
      const res = $("#sw-ai-res");
      b.disabled = true; res.textContent = "Đang thử…";
      try {
        await api("PATCH", "/api/settings", { aiProvider: provider, ...(provider === "openai" && key ? { openaiApiKey: key } : {}) });
        if (provider !== "openai") {
          const s = await api("GET", `/api/ai/${provider}-status`);
          if (!s.loggedIn) throw new Error(s.installed ? s.message : `Máy chưa cài ${provider === "claude" ? "Claude Code" : "Codex"}. Chọn cách khác hoặc nhờ người cài giúp.`);
        }
        const r = await api("POST", "/api/ai/test");
        res.innerHTML = `<span class="sw-ok">${ico("tick")} AI trả lời: “${esc(r.text)}”</span>`;
        await loadAll();
      } catch (err) { res.innerHTML = `<span class="sw-bad">Chưa được: ${esc(err.message)}</span>`; }
      finally { b.disabled = false; }
    }
    if (a === "login" && b.dataset.p === "zalo") return zaloQr();
    if (a === "login") {
      const platform = b.dataset.p;
      const el = $("#sw-login-st");
      el.hidden = false; el.innerHTML = `<span class="spin"></span> Đang mở cửa sổ đăng nhập ${platform === "zalo" ? "Zalo" : "Facebook"}…`;
      const s = await api("POST", "/api/login-sessions", { platform });
      loginId = s.id;
      clearInterval(poll);
      poll = setInterval(async () => {
        const x = await api("GET", `/api/login-sessions/${loginId}`).catch(() => null);
        if (!x) return;
        if (x.status === "waiting" || x.status === "opening") { el.innerHTML = `<span class="spin"></span> Cửa sổ đã mở. Hãy đăng nhập${platform === "zalo" ? " bằng cách quét mã QR với app Zalo trên điện thoại" : ""}. Xong tool tự nhận ra.`; return; }
        clearInterval(poll);
        if (x.status === "done") { toast("Đã thêm tài khoản", "ok"); await show(); }
        else el.innerHTML = `<span class="sw-bad">Chưa đăng nhập được (${esc(x.message || x.status)}). Bấm lại để thử.</span>`;
      }, 2500);
    }
  } catch (err) { toast(err.message, "bad"); b.disabled = false; }
}

document.addEventListener("click", (e) => { if (e.target.closest("#setup-host")) onClick(e); });
document.addEventListener("change", (e) => {
  const r = e.target;
  if (r.name === "sw-ai") { document.querySelectorAll(".sw-opt").forEach((x) => x.classList.toggle("on", x.contains(r))); $("#sw-ai-key").hidden = r.value !== "openai"; }
  if (r.name === "sw-mode") document.querySelectorAll(".sw-opt").forEach((x) => x.classList.toggle("on", x.contains(r)));
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#setup-host") && !$("#setup-host").hidden) close(); });

export async function openSetup(at = 0) { step = at; await refresh(); show(); }
window.__setup = { open: openSetup };

// Nút mở lại: nằm trong trang Cài đặt.
const shortcuts = document.querySelector("#set-shortcuts");
if (shortcuts) {
  const btn = Object.assign(document.createElement("button"), { type: "button", className: "ghost sm sw-open", innerHTML: `${ico("check")} Cài đặt từng bước` });
  btn.onclick = () => openSetup(0);
  shortcuts.prepend(btn);
}

// Lần đầu (chưa xong cài đặt) thì tự mở; bấm Đóng thì hôm nay không tự mở lại.
await refresh();
let later = "";
try { later = localStorage.getItem("dkg.setupLater") || ""; } catch {}
if (!st?.done && later !== new Date().toDateString()) openSetup(0);
document.addEventListener("click", (e) => { if (e.target.closest("[data-sw=close]")) { try { localStorage.setItem("dkg.setupLater", new Date().toDateString()); } catch {} } }, true);
