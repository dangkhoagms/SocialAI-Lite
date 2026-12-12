/* Keyword comment campaigns. */
const { state, $, api, esc, toast, modal, closeModal, avatar } = window.__app;

const HOW_LABEL = { live: " · <b>bình luận thật</b>", queue: " · <b>AI soạn, chờ bạn duyệt</b>", dry: " · chạy thử (chỉ gõ, không gửi)" };
const H_LABEL = { ok: "Đã bình luận", dry: "Chạy thử", queued: "Chờ duyệt", failed: "Lỗi", scan: "Đã quét", skip: "Bỏ qua" };
let list = [];

async function render() {
  const root = $("#cp-root");
  if (!root) return;
  try { list = await api("GET", "/api/campaigns"); } catch (e) { root.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
  // Chỉ hiện chiến dịch của "Tài khoản đang xem" (thanh bên); list giữ đủ để tìm theo id.
  const acc = window.__acc || "";
  const shown = list.filter((c) => !acc || c.accountId === acc);
  root.innerHTML = `
    <div class="cp-top">
      <p class="muted">Tự đọc bài mới trong nhóm, bài nào có từ khoá thì vào bình luận. Mỗi bài chỉ bình luận một lần, có giới hạn mỗi ngày.</p>
      <div class="row"><button class="sm" id="cp-style"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-pen"/></svg> Phong cách của tôi</button><button class="primary sm" id="cp-new"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Chiến dịch mới</button></div>
    </div>
    <div id="cp-brain"></div>
    ${shown.length ? "" : `<div class="empty big">${list.length ? "Tài khoản đang chọn chưa có chiến dịch nào." : "Chưa có chiến dịch nào."}</div>`}
    <div class="cp-list">${shown.map(card).join("")}</div>
    <div id="cp-guard" class="muted" style="margin-top:12px"></div>`;
  api("GET", "/api/guard").then((g) => {
    const el = $("#cp-guard", root); if (!el) return;
    el.innerHTML = `Giới hạn chung mỗi tài khoản: ${g.caps.hourly} lượt/giờ, ${g.caps.daily} lượt/24 giờ (đổi trong Cài đặt).` +
      g.accounts.filter((a) => a.last24h || a.blockedUntil).map((a) => `<div>${esc(a.label || a.id)}: ${a.last24h}/${g.caps.daily} lượt 24 giờ qua${a.blockedUntil && Date.parse(a.blockedUntil) > Date.now() ? ` · <b>đang nghỉ tới ${new Date(a.blockedUntil).toLocaleString("vi-VN")}</b> <button class="ghost sm" data-unblock="${esc(a.id)}">Cho chạy lại</button>` : ""}</div>`).join("");
  }).catch(() => {});
  renderBrain(root);
  $("#cp-new", root).onclick = () => openEditor();
  $("#cp-style", root).onclick = () => openStyle();
  root.onclick = async (e) => {
    const br = e.target.closest("[data-cb]");
    if (br) {
      try {
        if (br.dataset.cb === "learn") { toast("AI đang đọc kết quả bình luận và cập nhật sổ tay…"); const r = await api("POST", "/api/campaigns/brain/learn"); toast(r.playbook?.note || `Sổ tay có ${r.playbook?.rules.length || 0} quy tắc`, "ok"); }
        if (br.dataset.cb === "del") { if (!confirm("Xoá quy tắc này? Não bình luận sẽ không học lại quy tắc này.")) return; await api("POST", "/api/campaigns/brain/rules/remove", { text: br.dataset.text }); toast("Đã xoá quy tắc", "ok"); }
        renderBrain(root);
      } catch (err) { toast(err.message, "bad"); }
      return;
    }
    const u = e.target.closest("[data-unblock]");
    if (u) { try { await api("POST", `/api/guard/${u.dataset.unblock}/unblock`); toast("Đã cho tài khoản chạy lại", "ok"); render(); } catch (err) { toast(err.message, "bad"); } return; }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const c = list.find((x) => x.id === b.dataset.id);
    const act = b.dataset.act;
    try {
      if (act === "edit") return openEditor(c);
      if (act === "preview") return openPreview(c);
      if (act === "run") { await api("POST", `/api/campaigns/${c.id}/run`); toast("Đã đưa vào hàng chờ, chạy ngầm vài phút", "ok"); }
      if (act === "toggle") await api("PATCH", `/api/campaigns/${c.id}`, { active: !c.active });
      if (act === "del") {
        if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Bấm lần nữa"; return; }
        await api("DELETE", `/api/campaigns/${c.id}`);
      }
      render();
    } catch (err) { toast(err.message, "bad"); }
  };
}

/** Não bình luận: học từ lượt thích / trả lời dưới bình luận của mình và từ việc bạn duyệt, sửa, bỏ. */
async function renderBrain(root) {
  const el = $("#cp-brain", root);
  if (!el) return;
  let v;
  try { v = await api("GET", "/api/campaigns/brain"); } catch { return; }
  const pb = v.playbook;
  const CF = { cao: "Chắc", vua: "Khá chắc", thap: "Chưa chắc" };
  el.innerHTML = `<details class="card cp-brain" ${pb?.rules?.length ? "open" : ""}><summary><b>🧠 Não bình luận</b> <span class="muted">${pb ? `học ${new Date(pb.at).toLocaleString("vi-VN")} · ${pb.rules.length} quy tắc · tự học lại mỗi tuần` : "chưa học lần nào"}</span></summary>
    <p class="muted">Mỗi bình luận AI viết được lưu lại. Sau 1–4 ngày app quay lại đếm lượt thích và trả lời dưới bình luận của bạn; khi bạn duyệt, sửa hay bỏ một bản nháp, não cũng ghi nhận. Mỗi tuần AI đang chạy của chiến dịch rút ra cách bình luận khéo hơn và dùng cho các bình luận sau.</p>
    ${pb?.progress?.text ? `<p><b>Kết quả:</b> ${esc(pb.progress.text)}</p>` : ""}
    ${pb?.summary ? `<p>${esc(pb.summary)}</p>` : ""}
    ${pb?.note ? `<p class="muted">${esc(pb.note)}</p>` : ""}
    ${pb?.rules?.length ? `<ul class="fg-rules">${pb.rules.map((r) => `<li><span class="pill">${CF[r.confidence] || ""}</span> ${esc(r.text)}${r.evidence ? ` <span class="muted">— ${esc(r.evidence)}</span>` : ""} <button class="sm ghost" data-cb="del" data-text="${esc(r.text)}" title="Quy tắc sai: xoá và không học lại">✕</button></li>`).join("")}</ul>` : ""}
    ${v.blocked ? `<p class="muted">${v.blocked} quy tắc bạn đã xoá sẽ không được học lại.</p>` : ""}
    <div class="row"><button class="sm" data-cb="learn">Học lại ngay</button></div>
  </details>`;
}

function card(c) {
  const acc = state.accounts.find((a) => a.id === c.accountId);
  const today = new Date().toDateString();
  const okToday = (c.history || []).filter((h) => h.status === "ok" && new Date(h.at).toDateString() === today).length;
  return `<article class="card cp-card">
    <header class="cp-h">
      ${acc ? avatar(acc) : ""}
      <div><h3>${esc(c.name)}</h3><div class="muted">${c.groups.length} nhóm · mỗi ${c.intervalMin} phút · hôm nay ${okToday}/${c.dailyLimit}${c.reaction ? " · kèm thả cảm xúc" : ""}${HOW_LABEL[c.how] || ""}${c.aiMode ? " · AI viết bình luận" : ""}${c.runner === "extension" ? " · chạy qua extension Chrome" : ""}</div></div>
      <div class="spacer"></div>
      <span class="pill ${c.running ? "s-publishing" : c.active ? "s-published" : "s-draft"}">${c.running ? "Đang chạy" : c.active ? "Đang bật" : "Đang tắt"}</span>
    </header>
    <div class="cp-kw">${c.keywords.length ? c.keywords.map((k) => `<span class="tag">${esc(k)}</span>`).join("") : `<span class="muted">Mọi bài (không lọc từ khoá)</span>`}</div>
    <div class="cp-hist">${(c.history || []).slice(0, 6).map((h) => `<div class="h h-${h.status}"><span>${H_LABEL[h.status] || h.status}</span>
      <span class="muted">${new Date(h.at).toLocaleString("vi-VN")} · ${esc(h.group || "")}</span>
      <span class="hx">${esc(h.error || h.note || h.text || "")}${h.url ? ` <a href="${esc(h.url)}" target="_blank">mở bài</a>` : ""}</span></div>`).join("") || `<div class="muted">Chưa chạy lần nào.</div>`}</div>
    <footer class="cp-f">
      <button class="sm" data-act="toggle" data-id="${c.id}">${c.active ? "Tắt" : "Bật"}</button>
      <button class="sm" data-act="run" data-id="${c.id}">Chạy ngay</button>
      <button class="ghost sm" data-act="edit" data-id="${c.id}">Sửa</button>
      ${c.aiMode ? `<button class="ghost sm" data-act="preview" data-id="${c.id}" title="AI viết thử vài bình luận, không đăng gì">Xem thử bình luận</button>` : ""}
      <div class="spacer"></div>
      <button class="ghost sm danger" data-act="del" data-id="${c.id}">Xoá</button>
    </footer>
  </article>`;
}

async function openEditor(c, preset = {}) {
  const fbs = state.accounts.filter((a) => a.platform === "facebook");
  if (!fbs.length) return toast("Cần thêm một kênh Facebook trước", "bad");
  const v = c || { name: "", accountId: (fbs.find((a) => a.id === window.__acc) || fbs[0]).id, groups: [], keywords: [], comments: [], intervalMin: 480, dailyLimit: 10, active: false, dryRun: false, aiMode: true, aiPrompt: "", ...preset };
  let modelList = [];
  try { modelList = ((await api("GET", "/api/revidapi")).modelList || []).filter((m) => m.id !== "codex-auto-review"); } catch {}
  let defPrompt = "", studioImgs = [];
  try { defPrompt = (await api("GET", "/api/campaign-prompt")).prompt; } catch {}
  try { studioImgs = (await api("GET", "/api/studio")).filter((j) => j.kind === "image" && j.status === "done" && j.url); } catch {}
  const actSet = new Set(v.actAs?.length ? v.actAs : [""]);
  const imgSet = new Set(v.images || []);
  const picked = new Map(v.groups.map((g) => [g.id, g]));
  const m = modal(`<div class="cp-ed">
    <h2>${c ? "Sửa chiến dịch" : "Chiến dịch mới"}</h2>
    <label class="field"><span>Tên</span><input id="ce-name" value="${esc(v.name)}" placeholder="VD: Bình luận bài hỏi mua API" /></label>
    <label class="field"><span>Tài khoản</span><select id="ce-acc">${fbs.map((a) => `<option value="${a.id}" ${a.id === v.accountId ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select></label>
    <label class="field"><span>Chạy bằng</span><select id="ce-run">
      <option value="server" ${v.runner !== "extension" ? "selected" : ""}>Cửa sổ Chrome riêng của app (dùng cookie đã lưu của kênh)</option>
      <option value="extension" ${v.runner === "extension" ? "selected" : ""}>Extension SocialAI trên Chrome của bạn (dùng phiên Facebook đang đăng nhập)</option>
    </select><div class="hint" id="ce-run-hint"></div></label>
    <div class="field" id="ce-ids-box"><span>Bình luận với tư cách (chọn nhiều = mỗi bình luận lấy ngẫu nhiên một danh tính, như WF n8n)</span><div class="ce-ids" id="ce-ids"><span class="spin"></span></div><div class="hint" id="ce-ids-ext" hidden>Chạy bằng Extension chỉ bình luận được bằng trang cá nhân đang đăng nhập trong Chrome. Muốn bình luận bằng <b>trang (fanpage)</b>: đổi “Chạy bằng” ở trên sang <b>Cửa sổ Chrome riêng của app</b>.</div></div>
    <div class="field"><span>Nhóm <b id="ce-gc"></b> <span class="muted" id="ce-gfrom"></span></span><div class="row"><input id="ce-gq" placeholder="Tìm nhóm…" style="flex:1" /><button class="ghost sm" id="ce-gext" type="button" hidden>Lấy nhóm qua extension</button></div><div class="ce-groups" id="ce-groups"><span class="spin"></span></div></div>
    <label class="field"><span>Từ khoá (mỗi dòng một từ, để trống = mọi bài; không phân biệt dấu)</span><textarea id="ce-kw" rows="3">${esc(v.keywords.join("\n"))}</textarea></label>
    <label class="check"><input type="checkbox" id="ce-ai" ${v.aiMode ? "checked" : ""}/> AI đọc bài rồi viết bình luận riêng theo nội dung bài đăng</label>
    <label class="check"><input type="checkbox" id="ce-style" ${v.useMyStyle !== false ? "checked" : ""}/> Viết theo phong cách của tôi <a href="#" id="ce-style-open">(xem / học phong cách)</a></label>
    <div id="ce-ai-box">
      <label class="field"><span>Model</span><select id="ce-model"><option value="">Theo Trợ lý AI</option>${modelList.map((m) => `<option value="${esc(m.id)}" ${m.id === v.model ? "selected" : ""}>${esc(m.free ? `${m.name || m.id} — miễn phí` : `${m.name || m.id} — ~${m.creditsTurn ?? "?"} credit`)}</option>`).join("")}</select></label>
      <label class="field"><span>Hướng dẫn cho AI (để trống = mẫu mặc định: bình luận tự nhiên, đúng thông tin bài đăng)</span><textarea id="ce-prompt" rows="10">${esc(v.aiPrompt || defPrompt)}</textarea></label>
      <div class="muted">AI đọc chữ của bài + mô tả ảnh trong bài. 8 bình luận gần nhất được gửi kèm để không lặp; trùng ý quá 60% thì viết lại một lần.</div>
    </div>
    <label class="field" id="ce-cm-box"><span>Nội dung bình luận (mỗi dòng một mẫu, dùng {chào|hi} để xoay vòng chữ)</span><textarea id="ce-cm" rows="4">${esc(v.comments.join("\n"))}</textarea></label>
    <div class="field" id="ce-img-box"><span>Bình luận kèm ảnh <b id="ce-ic"></b> — chọn ảnh đã tạo ở AI viết bài</span>
      <div class="ce-imgs" id="ce-imgs">${[...new Set([...(v.images || []), ...studioImgs.map((j) => j.url)])].map((u) => `<label class="ce-img"><input type="checkbox" value="${esc(u)}" ${imgSet.has(u) ? "checked" : ""}/><img src="${esc(u)}" alt=""/></label>`).join("")}<label class="ce-img ce-up" title="Tải ảnh từ máy lên"><input type="file" id="ce-upf" accept="image/png,image/jpeg,image/webp" multiple hidden/><span><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-upload"/></svg><br/>Tải ảnh lên</span></label></div>
      <label class="field"><span>Tỉ lệ bình luận có ảnh: <b id="ce-rv">${v.imageRate || 0}%</b> (còn lại là bình luận chữ)</span><input type="range" id="ce-rate" min="0" max="100" step="10" value="${v.imageRate || 0}"/></label>
    </div>
    <div class="row2">
      <label class="field"><span>Quét lại mỗi (phút, tối thiểu 10)</span><input type="number" id="ce-int" min="10" value="${v.intervalMin}" /></label>
      <label class="field"><span>Tối đa bình luận/ngày</span><input type="number" id="ce-lim" min="1" max="50" value="${v.dailyLimit}" /></label>
    </div>
    <label class="field" id="ce-react-box"><span>Thả cảm xúc kèm theo</span><select id="ce-react">${[["", "Không"], ["like", "👍 Thích"], ["love", "❤️ Yêu thích"], ["care", "🥰 Thương thương"], ["haha", "😆 Haha"], ["wow", "😮 Wow"]].map(([k, t]) => `<option value="${k}" ${(v.reaction || "") === k ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <label class="check"><input type="checkbox" id="ce-act" ${v.active ? "checked" : ""}/> Bật tự chạy theo lịch</label>
    <div class="cp-f mt"><div class="spacer"></div><button class="ghost sm" id="ce-x">Huỷ</button><button class="primary sm" id="ce-save">Lưu</button></div>
  </div>`);
  let groups = [];
  const drawGroups = () => {
    const q = $("#ce-gq", m).value.toLowerCase();
    $("#ce-gc", m).textContent = picked.size ? `(${picked.size} đã chọn)` : "";
    $("#ce-groups", m).innerHTML = groups.filter((g) => !q || g.name.toLowerCase().includes(q)).map((g) =>
      `<label class="ce-g"><input type="checkbox" data-g='${esc(JSON.stringify({ id: g.id, name: g.name }))}' ${picked.has(g.id) ? "checked" : ""}/>${g.picture ? `<img src="${esc(g.picture)}" alt=""/>` : ""}<span>${esc(g.name)}</span></label>`).join("") || `<span class="muted">Không có nhóm</span>`;
  };
  let ids = [];
  const firstId = () => ids.find((x) => actSet.has(x.id));
  const drawIds = () => {
    $("#ce-ids", m).innerHTML = ids.map((x) => `<label class="ce-g"><input type="checkbox" data-id="${esc(x.id)}" ${actSet.has(x.id) ? "checked" : ""}/>${x.picture ? `<img src="${esc(x.picture)}" alt=""/>` : ""}<span>${esc(x.name)}${x.id ? "" : " (trang cá nhân)"}</span></label>`).join("");
  };
  const loadGroups = async (fresh) => {
    $("#ce-groups", m).innerHTML = `<span class="spin"></span> <span class="muted">đang đọc nhóm…</span>`;
    const who = firstId() || ids[0] || { id: "", name: "" };
    $("#ce-gfrom", m).textContent = `· nhóm mà ${who.name || "tài khoản"} đã tham gia`;
    const base = `/api/accounts/${$("#ce-acc", m).value}/groups?actAs=${encodeURIComponent(who.id)}`;
    let err = "";
    try {
      let d = await api("GET", base + "&cached=1");
      if (fresh || !(d.groups || []).length) d = await api("GET", base);
      groups = d.groups || [];
    } catch (e) { groups = []; err = e.message; }
    drawGroups();
    const accSel = $("#ce-acc", m);
    const others = [...accSel.options].filter((o) => o.value !== accSel.value).map((o) => o.textContent);
    const loggedOut = /hết phiên|chuyển hướng/.test(err);
    if (err) $("#ce-groups", m).innerHTML = `<span class="bad-t">Không đọc được nhóm của ${esc(who.name)}: ${esc(loggedOut ? "tài khoản này đang bị Facebook đăng xuất" : err)}.</span>${others.length ? ` <span class="muted">Chọn tài khoản khác ở ô <b>Tài khoản</b> phía trên (${others.map(esc).join(", ")}), hoặc đăng nhập lại rồi bấm Cập nhật phiên ở mục Tài khoản.</span>` : ""}`;
    else if (who.id) $("#ce-groups", m).insertAdjacentHTML("afterbegin", `<div class="hint">Trang chỉ bình luận được trong nhóm mà <b>trang</b> đã tham gia${groups.length ? "" : " — trang này chưa vào nhóm nào"}. Muốn thêm nhóm: vào <b>Săn nhóm &amp; bài</b> → ô <b>Tham gia bằng</b> → chọn “Trang: ${esc(who.name)}”.</div>`);
  };
  const loadIds = async () => {
    try {
      const d = await api("GET", `/api/accounts/${$("#ce-acc", m).value}/destinations?cached=1`);
      ids = [{ id: "", name: d.profile?.name || "Trang cá nhân", picture: d.profile?.picture }, ...(d.pages || [])];
    } catch { ids = [{ id: "", name: "Trang cá nhân" }]; }
    drawIds(); loadGroups();
  };
  $("#ce-ids", m).onchange = (e) => {
    const k = e.target.dataset.id; if (k === undefined) return;
    const before = firstId()?.id;
    e.target.checked ? actSet.add(k) : actSet.delete(k);
    if (!actSet.size) { actSet.add(k); e.target.checked = true; return toast("Cần ít nhất một danh tính", "bad"); }
    if (firstId()?.id !== before) { picked.clear(); loadGroups(); }
  };
  const imgSync = () => { $("#ce-ic", m).textContent = imgSet.size ? `(${imgSet.size} ảnh)` : ""; $("#ce-rv", m).textContent = $("#ce-rate", m).value + "%"; };
  const autoRate = () => { if (imgSet.size && +$("#ce-rate", m).value === 0) { $("#ce-rate", m).value = 50; toast("Đã đặt tỉ lệ bình luận có ảnh 50% — kéo thanh để đổi", "info"); } };
  $("#ce-imgs", m).onchange = async (e) => {
    if (e.target.id === "ce-upf") {
      for (const f of [...e.target.files]) {
        if (f.size > 15e6) { toast(`${f.name}: ảnh quá 15MB`, "bad"); continue; }
        try {
          const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
          const { url } = await api("POST", "/api/media/upload", { dataUrl });
          imgSet.add(url);
          e.target.closest(".ce-up").insertAdjacentHTML("beforebegin", `<label class="ce-img"><input type="checkbox" value="${esc(url)}" checked/><img src="${esc(url)}" alt=""/></label>`);
        } catch (err) { toast(err.message, "bad"); }
      }
      e.target.value = ""; autoRate(); return imgSync();
    }
    e.target.checked ? imgSet.add(e.target.value) : imgSet.delete(e.target.value); autoRate(); imgSync();
  };
  $("#ce-rate", m).oninput = imgSync; imgSync();
  $("#ce-acc", m).onchange = () => { picked.clear(); actSet.clear(); actSet.add(""); loadIds(); };
  $("#ce-gq", m).oninput = drawGroups;
  $("#ce-groups", m).onchange = (e) => { const g = JSON.parse(e.target.dataset.g); e.target.checked ? picked.set(g.id, g) : picked.delete(g.id); drawGroups(); };
  const runSync = () => {
    const ext = $("#ce-run", m).value === "extension";
    // Extension gõ bình luận bằng chính trang cá nhân đang đăng nhập: chưa hỗ trợ Page, ảnh, cảm xúc.
    for (const id of ["#ce-img-box", "#ce-react-box"]) $(id, m).hidden = ext;
    // Không ẩn "Bình luận với tư cách": giữ lại kèm lời giải thích để bạn biết đổi chỗ nào.
    $("#ce-ids", m).hidden = ext;
    $("#ce-ids-ext", m).hidden = !ext;
    $("#ce-gext", m).hidden = !ext;
    $("#ce-run-hint", m).textContent = ext
      ? "Chrome phải mở, có cài extension SocialAI và đăng nhập ĐÚNG tài khoản Facebook của kênh này (sai tài khoản sẽ tự dừng). Việc chạy trong một tab nền riêng, không đụng tab bạn đang xem. Bình luận bằng trang cá nhân, chỉ chữ."
      : "App tự mở Chrome riêng bằng cookie đã lưu — kênh hết phiên thì không chạy được.";
  };
  $("#ce-run", m).onchange = runSync; runSync();
  // Kênh hết phiên thì app không đọc được nhóm bằng cookie — nhờ extension đọc trong Chrome.
  $("#ce-gext", m).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api("POST", "/api/extension/run", { action: "groups", accountId: $("#ce-acc", m).value, options: { max: 300 } });
      if (!r.connected) toast(r.note || "Extension chưa kết nối", "warn");
      btn.textContent = "Đang chờ extension…";
      for (let i = 0; i < 120 && document.body.contains(m); i++) {
        await new Promise((ok) => setTimeout(ok, 3000));
        const t = await api("GET", `/api/extension/run/${r.taskId}`).catch(() => null);
        const task = t?.task || t;
        if (task?.status === "done") {
          if (task.result?.ok === false) throw new Error(task.result.error || "extension không lấy được nhóm");
          toast(`Extension lấy được ${task.result?.count ?? (task.result?.groups || []).length} nhóm`, "ok");
          await loadGroups();
          return;
        }
      }
      throw new Error("Extension chưa làm xong — kiểm tra Chrome đã mở và extension đang bật");
    } catch (err) { toast(err.message, "bad"); }
    finally { btn.disabled = false; btn.textContent = "Lấy nhóm qua extension"; }
  };
  const aiSync = () => { const on = $("#ce-ai", m).checked; $("#ce-ai-box", m).hidden = !on; $("#ce-cm-box", m).hidden = on; };
  $("#ce-ai", m).onchange = aiSync; aiSync();
  $("#ce-x", m).onclick = closeModal;
  $("#ce-style-open", m).onclick = (e) => { e.preventDefault(); openStyle(); };
  $("#ce-save", m).onclick = async () => {
    const body = {
      name: $("#ce-name", m).value, accountId: $("#ce-acc", m).value, groups: [...picked.values()],
      keywords: $("#ce-kw", m).value, comments: $("#ce-cm", m).value,
      intervalMin: +$("#ce-int", m).value, dailyLimit: +$("#ce-lim", m).value,
      aiMode: $("#ce-ai", m).checked, aiPrompt: $("#ce-prompt", m).value, model: $("#ce-model", m).value,
      actAs: ids.filter((x) => actSet.has(x.id)).map((x) => x.id), images: [...imgSet], imageRate: +$("#ce-rate", m).value,
      dryRun: false, confirmLive: true, reaction: $("#ce-react", m).value, active: $("#ce-act", m).checked,
      runner: $("#ce-run", m).value,
      useMyStyle: $("#ce-style", m).checked,
    };
    try {
      if (c) await api("PATCH", `/api/campaigns/${c.id}`, body); else await api("POST", "/api/campaigns", body);
      toast("Đã lưu chiến dịch", "ok"); closeModal(); render();
    } catch (err) { toast(err.message, "bad"); }
  };
  loadIds();
}

/* ------------------------- Xem thử bình luận (không đăng) ------------------------- */
async function openPreview(c) {
  const m = modal(`<div class="cp-ed"><h2>Xem thử bình luận · ${esc(c.name)}</h2>
    <p class="muted">AI viết thử cho vài bài chiến dịch đã đọc gần đây${c.useMyStyle !== false ? ", theo phong cách của bạn" : ""}. <b>Không đăng gì</b>, không ghi lịch sử.</p>
    <label class="field"><span>Hoặc dán nội dung một bài để thử (để trống = dùng bài gần đây)</span><textarea id="pv-text" rows="3"></textarea></label>
    <div id="pv-out"><span class="spin"></span> AI đang viết…</div>
    <div class="cp-f mt"><div class="spacer"></div><button class="sm" id="pv-again">Viết lại</button><button class="ghost sm" id="pv-x">Đóng</button></div></div>`);
  const run = async () => {
    $("#pv-out", m).innerHTML = `<span class="spin"></span> AI đang viết…`;
    try {
      const t = $("#pv-text", m).value.trim();
      const r = await api("POST", `/api/campaigns/${c.id}/preview`, t ? { texts: [t], limit: 1 } : { limit: 3 });
      $("#pv-out", m).innerHTML = r.items.map((x) => `<div class="card" style="margin:8px 0;padding:10px">
        <div class="muted">Bài: ${esc(String(x.post).slice(0, 160))}${x.url ? ` <a href="${esc(x.url)}" target="_blank">mở bài</a>` : ""}</div>
        <div style="margin-top:6px">${x.error ? `<span class="bad-t">Lỗi AI: ${esc(x.error)}</span>` : x.skipped ? `<i class="muted">AI bỏ qua bài này (không có gì hữu ích để nói)</i>` : `<svg class="ico" aria-hidden="true"><use href="/icons.svg#i-comment"/></svg> ${esc(x.comment)}`}</div></div>`).join("");
    } catch (err) { $("#pv-out", m).innerHTML = `<div class="alert bad">${esc(err.message)}</div>`; }
  };
  $("#pv-x", m).onclick = closeModal;
  $("#pv-again", m).onclick = run;
  run();
}

/* --------------------------- Phong cách của tôi --------------------------- */
async function openStyle() {
  let st;
  try { st = await api("GET", "/api/comment-style"); } catch (e) { return toast(e.message, "bad"); }
  const fbs = state.accounts.filter((a) => a.platform === "facebook");
  const m = modal(`<div class="cp-ed">
    <h2>Phong cách bình luận của tôi</h2>
    <p class="muted">AI dùng phần này để viết bình luận chiến dịch đúng giọng của bạn. Mẫu chỉ để bắt chước cách nói (xưng hô, độ dài, emoji…), không chép ý.</p>
    <div class="field"><span>Học từ Facebook của tôi</span>
      <div class="row"><select id="st-acc">${fbs.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join("")}</select><button class="sm" id="st-fb" ${fbs.length ? "" : "disabled"}>Đọc Facebook của tôi</button></div>
      <div class="hint">Extension mở Nhật ký hoạt động (bình luận) và trang cá nhân của bạn trong một tab nền, lấy chữ bạn đã viết làm mẫu. Chrome phải đăng nhập đúng tài khoản này. Chỉ đọc, không bấm gì.${st.facebookAt ? ` Lần đọc gần nhất: ${new Date(st.facebookAt).toLocaleString("vi-VN")}.` : ""}</div>
    </div>
    <label class="field"><span>Mô tả giọng văn <button class="ghost sm" id="st-an" type="button">AI tóm tắt từ mẫu</button></span>
      <textarea id="st-desc" rows="5" placeholder="VD: xưng mình – bạn, câu ngắn, hay dùng 'nha', ít emoji, thích hỏi lại người đăng…">${esc(st.description)}</textarea></label>
    <label class="field"><span>Bình luận mẫu của tôi (<b id="st-n">${st.samples.length}</b>, mỗi dòng một bình luận, tối đa 40)</span>
      <textarea id="st-samples" rows="8">${esc(st.samples.join("\n"))}</textarea></label>
    <div class="field"><span>Tự học từ bản bạn sửa trước khi duyệt (${st.learned.length})</span>
      <div class="muted" style="max-height:120px;overflow:auto">${st.learned.map((x) => `<div>• ${esc(x.text)}</div>`).join("") || "Chưa có — sửa một bình luận AI soạn trong hàng chờ duyệt rồi Duyệt, app sẽ học."}</div>
      ${st.learned.length ? `<button class="ghost sm" id="st-clear" type="button">Xoá phần tự học</button>` : ""}</div>
    <label class="check"><input type="checkbox" id="st-learn" ${st.learn ? "checked" : ""}/> Tự học khi tôi sửa nháp bình luận</label>
    <label class="check"><input type="checkbox" id="st-engage" ${st.engage ? "checked" : ""}/> Tăng tương tác: khi hợp, kết bằng câu hỏi ngắn tự nhiên để mọi người trả lời</label>
    <div class="cp-f mt"><div class="spacer"></div><button class="ghost sm" id="st-x">Đóng</button><button class="primary sm" id="st-save">Lưu</button></div>
  </div>`);
  let clearLearned = false;
  const save = async (extra = {}) => api("PATCH", "/api/comment-style", {
    description: $("#st-desc", m).value, samples: $("#st-samples", m).value,
    learn: $("#st-learn", m).checked, engage: $("#st-engage", m).checked,
    ...(clearLearned ? { learned: [] } : {}), ...extra,
  });
  $("#st-x", m).onclick = closeModal;
  if ($("#st-clear", m)) $("#st-clear", m).onclick = (e) => { clearLearned = true; e.currentTarget.textContent = "Sẽ xoá khi bấm Lưu"; };
  $("#st-save", m).onclick = async () => { try { await save(); toast("Đã lưu phong cách", "ok"); closeModal(); } catch (err) { toast(err.message, "bad"); } };
  $("#st-an", m).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "AI đang đọc mẫu…";
    try {
      await save(); // phân tích đúng các mẫu đang thấy
      const r = await api("POST", "/api/comment-style/analyze");
      $("#st-desc", m).value = r.description;
      toast("AI đã tóm tắt giọng văn — xem lại rồi bấm Lưu", "ok");
    } catch (err) { toast(err.message, "bad"); }
    finally { btn.disabled = false; btn.textContent = "AI tóm tắt từ mẫu"; }
  };
  $("#st-fb", m).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      await save();
      const r = await api("POST", "/api/comment-style/learn-facebook", { accountId: $("#st-acc", m).value });
      if (!r.connected) toast(r.note, "warn");
      btn.textContent = "Extension đang đọc…";
      for (let i = 0; i < 100 && document.body.contains(m); i++) {
        await new Promise((ok) => setTimeout(ok, 3000));
        const t = (await api("GET", `/api/extension/run/${r.taskId}`).catch(() => null))?.task;
        if (t?.status !== "done") continue;
        if (t.result?.ok === false) throw new Error(t.result.error || "extension không đọc được");
        toast(`Đã lấy ${t.result.added} mẫu mới (${t.result.comments} bình luận, ${t.result.posts} bài)`, "ok");
        const fresh = await api("GET", "/api/comment-style");
        $("#st-samples", m).value = fresh.samples.join("\n");
        $("#st-n", m).textContent = fresh.samples.length;
        if (!$("#st-desc", m).value.trim() && fresh.samples.length >= 3) $("#st-an", m).click();
        return;
      }
      throw new Error("Extension chưa làm xong — kiểm tra Chrome đang mở, extension bật và đã đăng nhập Facebook");
    } catch (err) { toast(err.message, "bad"); }
    finally { btn.disabled = false; btn.textContent = "Đọc Facebook của tôi"; }
  };
}

window.addEventListener("accchange", () => { if ($(".tab.active[data-tab='campaigns']")) render(); });
window.__campaigns = { onTab(tab) { if (tab === "campaigns") render(); }, openEditor };
setInterval(() => { if ($(".tab[data-tab='campaigns']")?.classList.contains("active") && !$("#modal-host.open")) render(); }, 10000);
