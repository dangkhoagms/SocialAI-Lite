/* Workflow tự động: "Khi nào chạy → Điều kiện → Làm gì". Mọi tin gửi khách và bài đăng vẫn đi qua Chờ duyệt. */
const { $, api, esc, toast, modal, closeModal, goto } = window.__app;

const DAYS = [[1, "T2"], [2, "T3"], [3, "T4"], [4, "T5"], [5, "T6"], [6, "T7"], [0, "CN"]];
const RUN_STATUS = { queued: ["Đang chờ", "info"], running: ["Đang chạy", "info"], waiting: ["Đang chờ bước sau", "info"], done: ["Xong", "ok"], failed: ["Lỗi", "bad"], limited: ["Vượt hạn mức", "warn"] };
let meta = null, items = [], runs = [], todos = [], pages = [], targets = [], fbSrc = [], rivals = [], ed = null, timer = null;

const RUNNABLE = document.body.dataset.edition === "sale" ? ["facebook", "zalo"] : ["facebook", "zalo", "telegram"];
const ONLY_FB = ["ai_post", "fb_groups", "page_advice"];
const TRIGGER_ICON = { schedule: "clock", message: "inbox", rival: "search", metric: "spark" };
const ONLY_CHAT = ["team_message"];
const tkey = (t) => `${t.accountId}|${t.threadId}`;
const curPf = () => window.__pf || "facebook";
const when = (iso) => iso ? new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "—";
const chk = (name, val, on, label) => `<label class="wf-chk"><input type="checkbox" data-f="${name}" value="${esc(val)}" ${on ? "checked" : ""}> ${esc(label)}</label>`;

function triggerText(t) {
  if (t.type === "schedule") {
    const days = t.days.length === 7 ? "mỗi ngày" : DAYS.filter(([d]) => t.days.includes(d)).map(([, l]) => l).join(", ");
    return `Lúc ${t.times.join(", ")} · ${days}`;
  }
  if (t.type === "rival") return `Đối thủ có bài mới${t.rivalIds.length ? ` (${t.rivalIds.length} đối thủ đã chọn)` : " (mọi đối thủ)"}${t.minPosts > 1 ? `, từ ${t.minPosts} bài` : ""}`;
  if (t.type === "metric") return `Điểm sức khoẻ ${t.pageIds.length} Page${t.below ? ` dưới ${t.below}` : ""}${t.below && t.drop ? " hoặc" : ""}${t.drop ? ` tụt từ ${t.drop} điểm` : ""} · kiểm mỗi giờ`;
  const sc = t.scopes.map((s) => meta.scopes[s].toLowerCase()).join(", ");
  const cond = [
    t.who && t.who !== "any" ? meta.who[t.who].toLowerCase() : "",
    t.hoursMode && t.hoursMode !== "any" && t.work ? `${meta.hoursModes[t.hoursMode].toLowerCase()} ${t.work.from}–${t.work.to}` : "",
  ].filter(Boolean);
  return `Có tin mới (${sc})${t.keywords.length ? ` chứa: ${t.keywords.join(", ")}` : ""}${cond.length ? ` · ${cond.join(" · ")}` : ""}`;
}

function stepText(s) {
  if (s.type === "notify") return `${meta.steps.notify} → ${s.target.kind === "chat" ? esc(s.target.label || "cuộc trò chuyện") : "lưu trong app"}`;
  if (s.type === "ai_post") return `${meta.steps.ai_post} · ${s.topics.length} chủ đề`;
  if (s.type === "ai_summary") return `${meta.steps.ai_summary} · ${s.hours} giờ qua`;
  if (s.type === "unreplied") return `${meta.steps.unreplied} · chờ quá ${s.hours} giờ`;
  if (s.type === "team_message") return `${meta.steps.team_message} · ${s.targets.length} người/nhóm · ${s.mode === "ai" ? "AI viết" : "nội dung cố định"}`;
  if (s.type === "auto_send") return `${meta.steps.auto_send} · ${s.mode === "text" ? "nội dung cố định" : "AI soạn"} · tối đa ${s.perThreadPerDay} tin/người/ngày`;
  if (s.type === "fb_groups") return `${meta.steps.fb_groups} · ${s.groups.length} group · từ khoá: ${esc(s.keywords.slice(0, 4).join(", "))}${s.keywords.length > 4 ? "…" : ""}`;
  if (s.type === "wait") return `Chờ ${s.minutes} phút`;
  if (s.type === "extract_tasks") return `${meta.steps.extract_tasks} · ${s.hours} giờ qua`;
  if (s.type === "due_tasks") return `${meta.steps.due_tasks} · trong ${s.hours} giờ tới`;
  if (s.type === "rival_digest") return `${meta.steps.rival_digest} · ${s.hours} giờ qua${s.rivalIds.length ? ` · ${s.rivalIds.length} đối thủ` : ""}`;
  if (s.type === "page_advice") return `${meta.steps.page_advice}${s.pageIds.length ? ` · ${s.pageIds.length} Page` : " · Page vừa tụt điểm"}`;
  return meta.steps[s.type];
}

function todoRow(t) {
  const due = t.due ? Date.parse(t.due) : null;
  const late = due && due < Date.now();
  return `<li class="wf-todo ${t.done ? "done" : ""}"><label class="wf-chk"><input type="checkbox" data-todo="done" data-id="${esc(t.id)}" ${t.done ? "checked" : ""}> <b>${esc(t.task)}</b></label>
    <span class="muted">${due ? `<span class="pill ${late && !t.done ? "bad" : "info"}">hạn ${when(t.due)}</span>` : `<span class="pill">chưa có hạn</span>`}${t.from ? ` · ${esc(t.from)}` : ""}${t.quote ? ` · “${esc(t.quote.slice(0, 90))}”` : ""}</span>
    <button class="sm ghost" data-todo="del" data-id="${esc(t.id)}" title="Xoá việc">✕</button></li>`;
}

function runRow(r) {
  const [label, cls] = RUN_STATUS[r.status] || [r.status, ""];
  const out = r.steps.map((s) => `<li><b>${esc(s.label || s.type)}</b> <span class="pill ${s.status === "ok" ? "ok" : s.status === "failed" ? "bad" : ""}">${esc(s.status === "ok" ? "xong" : s.status === "failed" ? "lỗi" : s.status)}</span> <span class="muted">${esc(s.note || "")}</span>${s.error ? `<div class="act-err">${esc(s.error)}</div>` : ""}${s.output ? `<pre class="wf-out">${esc(s.output)}</pre>` : s.draft ? `<pre class="wf-out">${esc(s.draft)}</pre>` : ""}</li>`).join("");
  return `<details class="wf-run"><summary><time>${when(r.at)}</time> <b>${esc(r.wfName)}</b> <span class="pill ${cls}">${label}</span> <span class="muted">${r.trigger?.author ? `· ${esc(r.trigger.author)}` : r.trigger?.slot ? `· lịch ${esc(r.trigger.slot.slice(11))}` : r.trigger?.type === "manual" ? "· chạy thử" : ""}</span>${r.error ? ` <span class="act-err">${esc(r.error)}</span>` : ""}</summary>${out ? `<ul>${out}</ul>` : `<div class="muted">Chưa có bước nào chạy.</div>`}</details>`;
}

async function render() {
  const root = $("#wf-root");
  if (!root) return;
  let others = 0;
  try {
    const pf = curPf();
    const [w, r, td] = await Promise.all([api("GET", `/api/workflows${RUNNABLE.includes(pf) ? `?platform=${pf}` : ""}`), api("GET", "/api/workflows/runs"), api("GET", "/api/workflows/todos").catch(() => [])]);
    meta = w.meta; items = w.items; todos = td;
    const mine = new Set(items.map((x) => x.id));
    runs = r.filter((x) => mine.has(x.wfId));
    others = w.total - items.length;
  } catch (e) { root.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  root.innerHTML = `
    <p class="muted">Dựng chuỗi việc tự chạy: <b>khi nào chạy → điều kiện → làm gì</b>. AI soạn trả lời hay viết bài đều nằm ở <a href="#" data-wf="duyet">Chờ duyệt</a>, bạn duyệt mới gửi hoặc đăng. Thông báo chỉ gửi tới cuộc trò chuyện do bạn chọn.</p>
    ${RUNNABLE.includes(curPf())
      ? `<div class="alert ok wf-pf">Đang xem workflow chạy trên <b>${esc(meta.platforms[curPf()])}</b>. Đổi nền tảng ở thanh bên để xem workflow của nền tảng khác${others ? ` (còn ${others} workflow ở nền tảng khác)` : ""}.</div>`
      : `<div class="alert warn wf-pf">Workflow hiện chạy trên Facebook, Zalo hoặc Telegram. Chọn một trong ba ở thanh bên để tạo workflow. Đang hiện tất cả workflow.</div>`}
    <div class="card wf-ai">
      <b><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> Nhờ AI tạo workflow</b>
      <textarea id="wf-ai-text" rows="2" placeholder="vd: mỗi sáng 9h tìm người cần mua giày chạy bộ trong các group chạy bộ rồi báo tôi qua Telegram">${esc(window.__wfAiText || "")}</textarea>
      <div class="row"><button class="primary sm" data-wf="ai"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-spark"/></svg> AI dựng workflow</button><span class="hint">AI chỉ dựng bản nháp từ các bước có sẵn. Bạn xem lại, sửa rồi mới bấm Lưu. Workflow chưa tự bật.</span></div>
    </div>
    <h3 class="wf-h">Mẫu có sẵn</h3>
    <div class="wf-tpls">${meta.templates.filter((t) => !RUNNABLE.includes(curPf()) || t.platforms.includes(curPf())).map((t) => `<div class="card wf-tpl"><span class="pill info">${esc(t.group)}</span><b>${esc(t.name)}</b><p class="muted">${esc(t.desc)}</p>${t.needs ? `<p class="hint">${esc(t.needs)}</p>` : ""}<button class="sm" data-wf="tpl" data-id="${t.id}"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Dùng mẫu này</button></div>`).join("")}</div>
    <div class="wf-bar"><h3 class="wf-h">Workflow của bạn</h3><button class="primary sm" data-wf="new"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Tạo workflow</button></div>
    ${items.length ? `<ul class="wf-list">${items.map((w) => {
      const lr = w.lastRun; const [ll, lc] = lr ? RUN_STATUS[lr.status] || [lr.status, ""] : ["", ""];
      return `<li class="card wf-item ${w.enabled ? "on" : ""}">
        <div class="wf-main">
          <div class="wf-title"><b>${esc(w.name)}</b> <span class="pill info">${esc(meta.platforms[w.platform] || w.platform)}</span> <span class="pill ${w.enabled ? "ok" : ""}">${w.enabled ? "Đang bật" : "Đang tắt"}</span></div>
          <div class="muted"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-${TRIGGER_ICON[w.trigger.type] || "clock"}"/></svg> ${esc(triggerText(w.trigger))}</div>
          <ol class="wf-steps">${w.steps.map((s) => `<li>${stepText(s)}</li>`).join("")}</ol>
          <div class="muted wf-meta">${w.runs || 0} lượt chạy${w.fails ? ` · ${w.fails} lỗi` : ""} · tối đa ${w.perHour} lượt/giờ${lr ? ` · lần cuối ${when(lr.at)} <span class="pill ${lc}">${ll}</span>` : ""}</div>
        </div>
        <div class="wf-actions">
          <button class="sm ${w.enabled ? "" : "primary"}" data-wf="toggle" data-id="${w.id}">${w.enabled ? "Tắt" : "Bật"}</button>
          <button class="sm" data-wf="run" data-id="${w.id}"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-run"/></svg> Chạy thử</button>
          <button class="sm ghost" data-wf="edit" data-id="${w.id}">Sửa</button>
          <button class="sm ghost" data-wf="del" data-id="${w.id}">Xoá</button>
        </div>
      </li>`;
    }).join("")}</ul>` : `<div class="empty">Chưa có workflow nào. Chọn một mẫu ở trên để bắt đầu.</div>`}
    ${todos.length || items.some((w) => w.steps.some((s) => s.type === "extract_tasks")) ? `<h3 class="wf-h">Việc bắt từ tin nhắn</h3>
    ${todos.some((t) => !t.done) ? `<ul class="wf-todos">${todos.filter((t) => !t.done).sort((a, b) => (Date.parse(a.due) || 9e15) - (Date.parse(b.due) || 9e15)).map(todoRow).join("")}</ul>` : `<div class="empty">Chưa có việc nào đang mở. Bước "AI bắt việc từ tin nhắn" sẽ thêm việc vào đây.</div>`}
    ${todos.some((t) => t.done) ? `<details class="wf-run"><summary>${todos.filter((t) => t.done).length} việc đã xong</summary><ul class="wf-todos">${todos.filter((t) => t.done).slice(0, 50).map(todoRow).join("")}</ul></details>` : ""}` : ""}
    <h3 class="wf-h">Lịch sử chạy</h3>
    ${runs.length ? `<div class="wf-runs">${runs.map(runRow).join("")}</div>` : `<div class="empty">Chưa có lượt chạy nào.</div>`}`;
}

/* ------------------------------ trình sửa ------------------------------ */

const blankStep = (type) => ({
  ai_reply: { type },
  auto_send: { type, mode: "ai", text: "", perThreadPerDay: 3, groups: false },
  team_message: { type, targets: [], mode: "text", text: "", sameForAll: true },
  ai_post: { type, topics: [], pageIds: [] },
  ai_summary: { type, platforms: ["zalo", "telegram"], hours: 14, focus: "" },
  unreplied: { type, platforms: ["zalo", "telegram", "facebook"], hours: 2 },
  fb_groups: { type, accountId: fbSrc[0]?.id || "", groups: [], keywords: ["cần mua", "cần tìm", "ai bán", "báo giá", "xin giá"], product: "", minScore: 60, postsPerGroup: 20 },
  extract_tasks: { type, platforms: [ed?.platform || "zalo"], hours: 6 },
  due_tasks: { type, hours: 24 },
  rival_digest: { type, rivalIds: [], hours: 24 },
  page_advice: { type, pageIds: [] },
  wait: { type, minutes: 30 },
  notify: { type, target: { kind: "app" }, text: "" },
})[type];

function stepForm(s, i) {
  let body = "";
  if (s.type === "team_message") {
    const list = targets.filter((t) => t.platform === ed.platform);
    const chosen = new Set((s.targets || []).map(tkey));
    const missing = (s.targets || []).filter((t) => !list.some((x) => tkey(x) === tkey(t)));
    body = `
    <div class="field"><span>Gửi cho (tối đa 30 người/nhóm)</span>${list.length || missing.length ? `<div class="wf-groups">${[...missing, ...list].map((t) => chk(`s${i}.targets`, tkey(t), chosen.has(tkey(t)), t.label)).join("")}</div>` : `<div class="hint">Chưa có cuộc trò chuyện ${esc(meta.platforms[ed.platform])} nào trong Hộp thư. Người trong team phải từng nhắn qua tài khoản đã kết nối thì mới hiện ở đây.</div>`}</div>
    <label class="field"><span>Nội dung</span><select data-f="s${i}.mode"><option value="text" ${s.mode !== "ai" ? "selected" : ""}>Gửi nội dung tôi viết</option><option value="ai" ${s.mode === "ai" ? "selected" : ""}>AI viết theo yêu cầu của tôi</option></select></label>
    <label class="field"><span>${s.mode === "ai" ? "Yêu cầu cho AI" : "Tin nhắn"} (chèn được {{name}} = tên người nhận, {{summary}} = kết quả bước trước)</span><textarea data-f="s${i}.text" rows="3" placeholder="${s.mode === "ai" ? "Lời chào buổi sáng, nhắc họp giao ban 9h và nộp báo cáo tuần trước 17h" : "Chào {{name}}, chúc ngày mới hiệu quả! Họp giao ban lúc 9h nhé."}">${esc(s.text || "")}</textarea></label>
    ${s.mode === "ai" ? `<label class="wf-chk"><input type="checkbox" data-f="s${i}.sameForAll" ${s.sameForAll !== false ? "checked" : ""}> Mọi người nhận cùng một tin (bỏ chọn để AI viết riêng từng người)</label>` : ""}
    <p class="hint">Gửi lần lượt, cách nhau 3–7 giây. Tin gửi bằng tài khoản Zalo/Telegram đã kết nối, như chính bạn nhắn.</p>`;
  }
  if (s.type === "auto_send") body = `
    <label class="field"><span>Nội dung gửi</span><select data-f="s${i}.mode"><option value="ai" ${s.mode !== "text" ? "selected" : ""}>AI soạn câu trả lời theo tin của khách</option><option value="text" ${s.mode === "text" ? "selected" : ""}>Gửi nội dung cố định</option></select></label>
    ${s.mode === "text" ? `<label class="field"><span>Nội dung (chèn được {{author}})</span><textarea data-f="s${i}.text" rows="3" placeholder="Chào {{author}}, shop đã nhận tin, mình trả lời ngay nhé!">${esc(s.text || "")}</textarea></label>` : ""}
    <div class="row"><label class="field"><span>Tối đa số tin tự gửi cho một người mỗi ngày</span><input type="number" min="1" max="10" data-f="s${i}.perThreadPerDay" value="${s.perThreadPerDay || 3}"></label></div>
    <label class="wf-chk"><input type="checkbox" data-f="s${i}.groups" ${s.groups ? "checked" : ""}> Trả lời cả tin trong nhóm</label>
    <p class="hint">Chỉ trả lời đúng người vừa nhắn, không nhắn cho người lạ. Chỉ <b>tự gửi</b> khi chế độ chung ở thanh trên là <b>AI tự làm</b>; chế độ khác thì câu trả lời vào Chờ duyệt. Messenger chỉ trả lời được trong 24 giờ kể từ tin cuối của khách.</p>`;
  if (s.type === "ai_reply") body = `<p class="hint">AI soạn câu trả lời cho tin vừa tới. Câu trả lời nằm ở Chờ duyệt, bạn duyệt mới gửi.</p>`;
  if (s.type === "ai_post") body = `
    <label class="field"><span>Chủ đề (mỗi dòng một chủ đề, dùng lần lượt)</span><textarea data-f="s${i}.topics" rows="4" placeholder="Mẹo chọn giày chạy bộ&#10;Khuyến mãi cuối tuần">${esc((s.topics || []).join("\n"))}</textarea></label>
    <div class="field"><span>Đăng lên Page</span>${pages.length ? pages.map((p) => chk(`s${i}.pageIds`, p.id, s.pageIds?.includes(p.id), p.name)).join("") : `<div class="hint">Chưa kết nối Fanpage. Vào Fanpage (API) để kết nối trước.</div>`}</div>
    <p class="hint">Bài nằm ở Chờ duyệt, bạn duyệt mới đăng.</p>`;
  if (s.type === "ai_summary") body = `
    <p class="hint">Đọc tin ${esc(meta.platforms[ed.platform])} (riêng và nhóm).</p>
    <label class="field"><span>Trong bao nhiêu giờ qua</span><input type="number" min="1" max="72" data-f="s${i}.hours" value="${s.hours}"></label>
    <label class="field"><span>Chú ý thêm (tuỳ chọn)</span><input data-f="s${i}.focus" value="${esc(s.focus || "")}" placeholder="vd: tôi tên Khoa, phụ trách kho"></label>`;
  if (s.type === "unreplied") body = `
    <p class="hint">Tin riêng ${esc(meta.platforms[ed.platform])} của khách mà bạn chưa trả lời.</p>
    <label class="field"><span>Chờ quá bao nhiêu giờ</span><input type="number" min="1" max="72" data-f="s${i}.hours" value="${s.hours}"></label>`;
  if (s.type === "wait") body = `
    <label class="field"><span>Chờ bao nhiêu phút rồi mới làm bước sau (1–240)</span><input type="number" min="1" max="240" data-f="s${i}.minutes" value="${s.minutes || 30}"></label>
    <p class="hint">Lượt chạy tạm dừng, không chặn việc khác. Tắt app trong lúc chờ thì mở lại sẽ chạy tiếp. Sửa workflow trong lúc chờ thì lượt đó dừng.</p>`;
  if (s.type === "extract_tasks") body = `
    <label class="field"><span>Đọc tin ${esc(meta.platforms[ed.platform])} trong bao nhiêu giờ qua</span><input type="number" min="1" max="72" data-f="s${i}.hours" value="${s.hours || 6}"></label>
    <p class="hint">AI rút việc bạn được giao hoặc đã hứa làm, kèm hạn ("mai", "thứ 6", "trước 17h" đổi thành ngày giờ cụ thể). Việc lưu ở mục <b>Việc bắt từ tin nhắn</b> dưới danh sách workflow, không thêm trùng việc đang mở.</p>`;
  if (s.type === "due_tasks") body = `
    <label class="field"><span>Nhắc việc tới hạn trong bao nhiêu giờ tới (kèm việc đã quá hạn)</span><input type="number" min="1" max="168" data-f="s${i}.hours" value="${s.hours || 24}"></label>`;
  if (s.type === "rival_digest") body = rivals.length ? `
    <div class="field"><span>Đối thủ (không chọn = đối thủ vừa có bài mới, hoặc tất cả nếu chạy theo giờ)</span><div class="wf-groups">${rivals.map((r) => chk(`s${i}.rivalIds`, r.id, s.rivalIds?.includes(r.id), r.name)).join("")}</div></div>
    <label class="field"><span>Bài app thấy lần đầu trong bao nhiêu giờ qua</span><input type="number" min="1" max="168" data-f="s${i}.hours" value="${s.hours || 24}"></label>
    <p class="hint">AI tóm tắt: họ đang đẩy gì, bài nào ăn khách, bạn nên làm gì. Bài đối thủ lấy từ mục Đối thủ (cần MongoDB).</p>`
    : `<p class="hint">Chưa có đối thủ nào. Vào mục Đối thủ để thêm trước.</p>`;
  if (s.type === "page_advice") body = `
    <div class="field"><span>Page (không chọn = Page vừa tụt điểm)</span>${pages.length ? pages.map((p) => chk(`s${i}.pageIds`, p.id, s.pageIds?.includes(p.id), p.name)).join("") : `<div class="hint">Chưa kết nối Fanpage. Vào Fanpage (API) để kết nối trước.</div>`}</div>
    <p class="hint">Giống nút đề xuất ở Fanpage (API) → Tăng tương tác: AI viết 5–7 việc cụ thể tuần này. Chỉ đề xuất, không tự đăng.</p>`;
  if (s.type === "fb_groups") {
    const acc = fbSrc.find((a) => a.id === s.accountId);
    const joinedIds = new Set((acc?.groups || []).map((g) => g.id));
    const found = (s._found?.items || []).filter((g) => !joinedIds.has(g.id));
    const known = new Set([...joinedIds, ...found.map((g) => g.id)]);
    const extra = (s.groups || []).filter((g) => !known.has(g));
    const fs = s._found;
    const foundHtml = !fs ? "" : fs.status === "running" ? `<p class="hint">Đang tìm group «${esc(fs.q)}» trên Facebook… (khoảng 20–60 giây)</p>`
      : fs.status === "failed" ? `<p class="hint bad">Không tìm được: ${esc(fs.error || "lỗi")}</p>`
      : `<div class="field"><span>Kết quả trên Facebook cho «${esc(fs.q)}» (${fs.items.length})</span>${fs.items.length ? `<div class="wf-groups">${fs.items.map((g) => `<div class="wf-gfound">${chk(`s${i}.groups`, g.id, s.groups?.includes(g.id), g.name)}${g.meta ? `<span class="hint">${esc(g.meta)}</span>` : ""}${g.joined || joinedIds.has(g.id) ? `<span class="pill ok">đã tham gia</span>` : g.asked ? `<span class="pill">đã xin vào</span>` : `<button type="button" class="sm ghost" data-ed="join" data-i="${i}" data-gid="${esc(g.id)}">Xin vào</button>`}<a href="${esc(g.url)}" target="_blank" rel="noopener" class="hint">mở</a></div>`).join("")}</div><p class="hint">Group riêng tư phải tham gia rồi mới đọc được bài. Mỗi ngày nên xin vào ít group để tài khoản an toàn.</p>` : `<p class="hint">Không thấy group nào, thử từ khoá khác.</p>`}</div>`;
    body = fbSrc.length ? `
    <label class="field"><span>Đọc bằng tài khoản Facebook</span><select data-f="s${i}.accountId"><option value="">— chọn tài khoản —</option>${fbSrc.map((a) => `<option value="${esc(a.id)}" ${a.id === s.accountId ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select></label>
    ${acc ? `<div class="field"><span>Tìm group</span><div class="row wf-gsearch"><input data-gq="${i}" value="${esc(s._q || "")}" placeholder="vd: ERP, chủ doanh nghiệp, kế toán…"><button type="button" class="sm" data-ed="gsearch" data-i="${i}"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-search"/></svg> Tìm trên Facebook</button></div><p class="hint">Gõ để lọc group đã tham gia bên dưới. Bấm Tìm trên Facebook để tìm group mới.</p></div>${foundHtml}` : ""}
    ${acc?.groups.length ? `<div class="field"><span>Group đã tham gia (tối đa 10 group mỗi workflow)</span><div class="wf-groups" data-gl="${i}">${acc.groups.map((g) => chk(`s${i}.groups`, g.id, s.groups?.includes(g.id), g.name)).join("")}</div></div>` : acc ? `<p class="hint">Chưa có danh sách group của tài khoản này. Dán link group ở ô dưới, hoặc vào Săn nhóm &amp; bài để lấy danh sách.</p>` : ""}
    <label class="field"><span>Thêm group khác (link hoặc ID, mỗi dòng một group)</span><textarea data-f="s${i}.groupsExtra" rows="2" placeholder="https://www.facebook.com/groups/123456789">${esc(extra.join("\n"))}</textarea></label>
    <label class="field"><span>Từ khoá người cần mua hay dùng (cách nhau dấu phẩy, không phân biệt dấu)</span><input data-f="s${i}.keywords" value="${esc((s.keywords || []).join(", "))}"></label>
    <label class="field"><span>Bạn bán gì (để AI chấm đúng khách; để trống = lấy hồ sơ doanh nghiệp)</span><input data-f="s${i}.product" value="${esc(s.product || "")}" placeholder="vd: giày chạy bộ chính hãng, giá 1–3 triệu"></label>
    <div class="row"><label class="field"><span>Chỉ báo khách từ (điểm 0–100)</span><input type="number" min="0" max="100" data-f="s${i}.minScore" value="${s.minScore ?? 60}"></label>
    <label class="field"><span>Đọc bao nhiêu bài mới mỗi group</span><input type="number" min="5" max="40" data-f="s${i}.postsPerGroup" value="${s.postsPerGroup || 20}"></label></div>
    <p class="hint">Chỉ đọc bài bằng phiên Facebook đã đăng nhập, không bình luận hay nhắn tin. Khách tìm được lưu ở mục Săn nhóm &amp; bài. Nên chạy 1–2 lần/ngày để tài khoản an toàn.</p>`
      : `<p class="hint">Chưa có tài khoản Facebook nào. Vào Tài khoản để thêm trước.</p>`;
  }
  if (s.type === "notify") {
    const cur = s.target.kind === "chat" ? `${s.target.accountId}|${s.target.threadId}` : "app";
    body = `
    <label class="field"><span>Gửi tới</span><select data-f="s${i}.target"><option value="app" ${cur === "app" ? "selected" : ""}>Chỉ lưu trong app (xem ở Lịch sử chạy)</option>${targets.map((t) => `<option value="${esc(`${t.accountId}|${t.threadId}`)}" ${cur === `${t.accountId}|${t.threadId}` ? "selected" : ""}>${esc(t.label)}</option>`).join("")}</select></label>
    <p class="hint">Nên chọn cuộc trò chuyện của chính bạn (Telegram: Saved Messages, Zalo: Cloud của tôi). Cuộc trò chuyện phải từng có tin trong Hộp thư mới hiện ở đây.</p>
    <label class="field"><span>Nội dung (để trống = mặc định)</span><textarea data-f="s${i}.text" rows="3" placeholder="${ed.trigger.type === "message" ? "{{platformLabel}} · {{author}}: {{text}}" : "{{summary}}"}">${esc(s.text || "")}</textarea></label>
    <p class="hint">Chèn được: <code>{{author}}</code> <code>{{text}}</code> <code>{{platformLabel}}</code> <code>{{summary}}</code> <code>{{time}}</code> <code>{{workflow}}</code>${ed.trigger.type === "rival" ? ` <code>{{rivalName}}</code> <code>{{added}}</code>` : ""}${ed.trigger.type === "metric" ? ` <code>{{pageName}}</code> <code>{{score}}</code> <code>{{reason}}</code>` : ""}. <code>{{summary}}</code> gồm kết quả của mọi bước đọc/tóm tắt phía trên.</p>`;
  }
  return `<div class="card wf-step"><div class="wf-step-head"><b>Bước ${i + 1}</b>
    <select data-f="s${i}.type">${Object.entries(meta.steps).filter(([k]) => ((k !== "ai_reply" && k !== "auto_send") || ed.trigger.type === "message") && (!ONLY_FB.includes(k) || ed.platform === "facebook") && (!ONLY_CHAT.includes(k) || ed.platform !== "facebook")).map(([k, l]) => `<option value="${k}" ${k === s.type ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
    <button class="sm ghost" data-ed="up" data-i="${i}" ${i ? "" : "disabled"} title="Lên">↑</button>
    <button class="sm ghost" data-ed="rm" data-i="${i}" title="Bỏ bước">✕</button></div>${body}</div>`;
}

function editorHtml() {
  const t = ed.trigger;
  const trig = t.type === "schedule"
    ? `<label class="field"><span>Giờ chạy (giờ Việt Nam, cách nhau dấu phẩy)</span><input data-f="t.times" value="${esc((t.times || []).join(", "))}" placeholder="08:00, 17:30"></label>
       <div class="field"><span>Ngày trong tuần</span>${DAYS.map(([d, l]) => chk("t.days", d, (t.days || []).includes(d), l)).join("")}</div>`
    : t.type === "rival"
    ? (rivals.length ? `<p class="hint">Chạy khi app quét đối thủ (mục Đối thủ, bật tự quét mỗi ngày hoặc bấm Quét) và thấy bài mới. Chỉ tính lượt quét sau lúc bật workflow.</p>
       <div class="field"><span>Đối thủ (không chọn = mọi đối thủ)</span><div class="wf-groups">${rivals.map((r) => chk("t.rivalIds", r.id, (t.rivalIds || []).includes(r.id), `${r.name}${r.auto ? "" : " (chưa bật tự quét)"}`)).join("")}</div></div>
       <label class="field"><span>Chỉ khi có từ bao nhiêu bài mới</span><input type="number" min="1" max="50" data-f="t.minPosts" value="${t.minPosts || 1}"></label>`
      : `<div class="alert warn">Chưa có đối thủ nào. Vào mục Đối thủ để thêm trang đối thủ và bật tự quét trước.</div>`)
    : t.type === "metric"
    ? `<p class="hint">Mỗi giờ xem điểm sức khoẻ Page (0–100) tính từ số liệu đã lưu, không gọi thêm Facebook. Số liệu được Não tự động hoặc Tăng tương tác cập nhật.</p>
       <div class="field"><span>Page theo dõi</span>${pages.length ? pages.map((p) => chk("t.pageIds", p.id, (t.pageIds || []).includes(p.id), p.name)).join("") : `<div class="hint">Chưa kết nối Fanpage. Vào Fanpage (API) để kết nối trước.</div>`}</div>
       <div class="row"><label class="field"><span>Báo khi điểm xuống dưới (0 = tắt)</span><input type="number" min="0" max="100" data-f="t.below" value="${t.below ?? 50}"></label>
       <label class="field"><span>Hoặc tụt từ bao nhiêu điểm so với lần kiểm trước (0 = tắt)</span><input type="number" min="0" max="100" data-f="t.drop" value="${t.drop ?? 10}"></label></div>
       <p class="hint">Dưới ngưỡng chỉ báo một lần lúc vừa rơi xuống, không báo lặp mỗi giờ.</p>`
    : `<p class="hint">Khi có tin mới trên ${esc(meta.platforms[ed.platform])} vào Hộp thư.</p>
       <div class="field"><span>Loại tin</span>${Object.entries(meta.scopes).map(([k, l]) => chk("t.scopes", k, (t.scopes || []).includes(k), l)).join("")}</div>
       <label class="field"><span>Chỉ khi tin chứa một trong các từ (để trống = mọi tin; không phân biệt dấu)</span><input data-f="t.keywords" value="${esc((t.keywords || []).join(", "))}" placeholder="giá, bao nhiêu, ship"></label>
       <div class="row"><label class="field"><span>Người nhắn</span><select data-f="t.who">${Object.entries(meta.who).map(([k, l]) => `<option value="${k}" ${k === (t.who || "any") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
       <label class="field"><span>Thời gian</span><select data-f="t.hoursMode">${Object.entries(meta.hoursModes).map(([k, l]) => `<option value="${k}" ${k === (t.hoursMode || "any") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label></div>
       ${t.who && t.who !== "any" ? `<p class="hint">Khách mới = cuộc trò chuyện chưa có tin nào trước đó trong Hộp thư của app.</p>` : ""}
       ${t.hoursMode && t.hoursMode !== "any" ? `<div class="row"><label class="field"><span>Giờ làm việc từ</span><input data-f="t.work.from" value="${esc(t.work?.from || "08:00")}" placeholder="08:00"></label>
       <label class="field"><span>đến</span><input data-f="t.work.to" value="${esc(t.work?.to || "17:30")}" placeholder="17:30"></label></div>
       <div class="field"><span>Ngày làm việc (giờ Việt Nam)</span>${DAYS.map(([d, l]) => chk("t.work.days", d, (t.work?.days || [1, 2, 3, 4, 5, 6]).includes(d), l)).join("")}</div>` : ""}`;
  return `<div class="modal-head"><h3>${ed.id ? "Sửa workflow" : "Tạo workflow"}</h3><button class="ghost sm" data-ed="close" aria-label="Đóng">✕</button></div>
    <div class="wf-editor">
      ${ed._ai ? `<div class="alert ${ed._ai.issues.length ? "warn" : "ok"}"><b>AI đã dựng bản nháp.</b> ${esc(ed._ai.explain || "")}${ed._ai.issues.length ? `<ul class="wf-issues">${ed._ai.issues.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</div>` : ""}
      <label class="field"><span>Tên</span><input data-f="name" value="${esc(ed.name || "")}" placeholder="vd: Bản tin sáng"></label>
      <label class="field"><span>Nền tảng chạy</span><select data-f="platform">${RUNNABLE.map((k) => `<option value="${k}" ${k === ed.platform ? "selected" : ""}>${esc(meta.platforms[k])}</option>`).join("")}</select></label>
      <h4>1. Khi nào chạy</h4>
      <label class="field"><span>Kích hoạt</span><select data-f="t.type">${Object.entries(meta.triggers).filter(([k]) => k !== "metric" || ed.platform === "facebook").map(([k, l]) => `<option value="${k}" ${k === t.type ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      ${trig}
      <h4>2. Làm gì</h4>
      ${ed.steps.map(stepForm).join("")}
      <button class="sm" data-ed="add"><svg class="ico" aria-hidden="true"><use href="/icons.svg#i-plus"/></svg> Thêm bước</button>
      <h4>3. Giới hạn</h4>
      <label class="field"><span>Tối đa số lượt chạy mỗi giờ</span><input type="number" min="1" max="60" data-f="perHour" value="${ed.perHour || 20}"></label>
      <label class="wf-chk"><input type="checkbox" data-f="enabled" ${ed.enabled ? "checked" : ""}> Bật ngay sau khi lưu</label>
      <div class="row wf-save"><button class="primary" data-ed="save">Lưu</button><button class="ghost" data-ed="close">Huỷ</button></div>
    </div>`;
}

function readForm(box) {
  for (const el of box.querySelectorAll("[data-f]")) {
    const f = el.dataset.f;
    if (el.type === "checkbox" && f !== "enabled") continue;
    const v = el.type === "checkbox" ? el.checked : el.value;
    if (f === "name") ed.name = v;
    else if (f === "perHour") ed.perHour = Number(v);
    else if (f === "platform") ed.platform = v;
    else if (f === "enabled") ed.enabled = v;
    else if (f === "t.type") ed.trigger.type = v;
    else if (f === "t.times") ed.trigger.times = v.split(",").map((x) => x.trim()).filter(Boolean);
    else if (f === "t.keywords") ed.trigger.keywords = v.split(",").map((x) => x.trim()).filter(Boolean);
    else if (f === "t.who" || f === "t.hoursMode") ed.trigger[f.slice(2)] = v;
    else if (f === "t.minPosts" || f === "t.below" || f === "t.drop") ed.trigger[f.slice(2)] = Number(v);
    else if (f === "t.work.from" || f === "t.work.to") (ed.trigger.work ||= {})[f.slice(7)] = v.trim();
    else if (/^s\d+\./.test(f)) {
      const [, i, key] = /^s(\d+)\.(\w+)$/.exec(f);
      const s = ed.steps[Number(i)];
      if (key === "type") { if (s.type !== v) ed.steps[Number(i)] = blankStep(v); }
      else if (key === "topics") s.topics = v.split("\n").map((x) => x.trim()).filter(Boolean);
      else if (key === "hours" || key === "minScore" || key === "postsPerGroup" || key === "perThreadPerDay" || key === "minutes") s[key] = Number(v);
      else if (key === "keywords") s.keywords = v.split(",").map((x) => x.trim()).filter(Boolean);
      else if (key === "groupsExtra") s._extra = v.split("\n").map((x) => x.trim()).filter(Boolean);
      else if (key === "accountId") { if (s.accountId !== v) s.groups = []; s.accountId = v; }
      else if (key === "target") { const t = targets.find((x) => `${x.accountId}|${x.threadId}` === v); s.target = t ? { kind: "chat", ...t } : { kind: "app" }; }
      else s[key] = v;
    }
  }
  const boxes = (name) => [...box.querySelectorAll(`input[type=checkbox][data-f="${name}"]`)];
  const pick = (name, num = false) => { const b = boxes(name); return b.length ? b.filter((x) => x.checked).map((x) => (num ? Number(x.value) : x.value)) : null; };
  const tt = ed.trigger.type;
  if (tt === "schedule") { const v = pick("t.days", true); if (v) ed.trigger.days = v; }
  else if (tt === "message") {
    const v = pick("t.scopes"); if (v) ed.trigger.scopes = v;
    const w = pick("t.work.days", true); if (w) (ed.trigger.work ||= {}).days = w;
  } else if (tt === "rival") { const v = pick("t.rivalIds"); if (v) ed.trigger.rivalIds = v; }
  else if (tt === "metric") { const v = pick("t.pageIds"); if (v) ed.trigger.pageIds = v; }
  ed.steps.forEach((s, i) => {
    for (const k of ["pageIds", "rivalIds"]) { const b = boxes(`s${i}.${k}`); if (b.length) s[k] = b.filter((x) => x.checked).map((x) => x.value); }
    if (s.type === "team_message") {
      const b = boxes(`s${i}.targets`);
      if (b.length) {
        const pool = [...targets, ...(s.targets || [])];
        s.targets = b.filter((x) => x.checked).map((x) => pool.find((t) => tkey(t) === x.value)).filter(Boolean);
      }
      const same = box.querySelector(`input[type=checkbox][data-f="s${i}.sameForAll"]`);
      if (same) s.sameForAll = same.checked;
    }
    if (s.type === "auto_send") { const g = box.querySelector(`input[type=checkbox][data-f="s${i}.groups"]`); if (g) s.groups = g.checked; }
    if (s.type === "fb_groups") {
      const b = boxes(`s${i}.groups`);
      const known = new Set(b.map((x) => x.value));
      const kept = b.length ? b.filter((x) => x.checked).map((x) => x.value) : [];
      const extra = s._extra ?? (s.groups || []).filter((g) => !known.has(g));
      s.groups = [...new Set([...kept, ...extra])];
      delete s._extra;
    }
  });
}

function fixTrigger() {
  const t = ed.trigger;
  if (t.type === "metric" && ed.platform !== "facebook") t.type = "schedule";
  if (t.type === "schedule") { t.times ||= ["08:00"]; t.days ||= [1, 2, 3, 4, 5, 6]; }
  else if (t.type === "rival") { t.rivalIds ||= []; t.minPosts ||= 1; }
  else if (t.type === "metric") { t.pageIds ||= []; t.below ??= 50; t.drop ??= 10; }
  else {
    t.scopes ||= ["private", "comment"]; t.keywords ||= []; t.who ||= "any"; t.hoursMode ||= "any";
    if (t.hoursMode !== "any") t.work = { from: "08:00", to: "17:30", days: [1, 2, 3, 4, 5, 6], ...(t.work || {}) };
  }
  if (ed.platform !== "facebook") ed.steps = ed.steps.map((s) => (ONLY_FB.includes(s.type) ? blankStep("notify") : s));
  else ed.steps = ed.steps.map((s) => (ONLY_CHAT.includes(s.type) ? blankStep("notify") : s));
  for (const s of ed.steps) if (s.type === "team_message") s.targets = (s.targets || []).filter((t) => t.platform === ed.platform);
  if (t.type !== "message") ed.steps = ed.steps.map((s) => (s.type === "ai_reply" || s.type === "auto_send" ? blankStep("notify") : s));
}

const fold = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase().trim();

/** Tìm group mới trên Facebook bằng tài khoản đã chọn (chạy nền, hỏi lại tới khi xong). */
async function groupSearch(box, i, redraw) {
  const s = ed.steps[i];
  const q = String(s._q || "").trim();
  if (q.length < 2) return toast("Gõ từ khoá tìm group, vd: ERP", "err");
  if (!s.accountId) return toast("Chọn tài khoản Facebook trước", "err");
  if (s._found?.status === "running") return;
  s._found = { q, status: "running", items: [] }; redraw();
  try {
    const job = await api("POST", "/api/mk/groupsearch", { accountId: s.accountId, q });
    for (let n = 0; n < 60; n++) {
      await new Promise((r) => setTimeout(r, 3000));
      if (!ed || ed.steps[i] !== s) return;
      const j = (await api("GET", "/api/mk/groupscans")).find((x) => x.id === job.id);
      if (j && j.status !== "running") { readForm(box); s._found = { q, status: j.status, items: j.items || [], error: j.error }; return redraw(); }
    }
    throw new Error("quá lâu chưa xong, thử lại sau");
  } catch (err) { readForm(box); s._found = { q, status: "failed", items: [], error: err.message }; redraw(); }
}

async function openEditor(data) {
  ed = structuredClone(data);
  if (!RUNNABLE.includes(ed.platform)) ed.platform = RUNNABLE.includes(curPf()) ? curPf() : "zalo";
  try { [targets, pages, fbSrc, rivals] = await Promise.all([api("GET", "/api/workflows/targets"), api("GET", "/api/fbgraph").then((g) => g.pages || []).catch(() => []), api("GET", "/api/workflows/fb-sources").catch(() => []), api("GET", "/api/workflows/sources").then((x) => x.rivals || []).catch(() => [])]); } catch { targets = []; }
  for (const s of ed.steps) if (s.type === "fb_groups" && !s.accountId && fbSrc.length === 1) s.accountId = fbSrc[0].id;
  const box = modal(editorHtml());
  const redraw = () => { box.innerHTML = editorHtml(); };
  box.oninput = (e) => {
    const i = e.target.dataset?.gq;
    if (i === undefined) return;
    ed.steps[Number(i)]._q = e.target.value;
    const q = fold(e.target.value);
    box.querySelectorAll(`.wf-groups[data-gl="${i}"] .wf-chk`).forEach((l) => { l.hidden = !!q && !fold(l.textContent).includes(q); });
  };
  box.onkeydown = (e) => { if (e.key === "Enter" && e.target.dataset?.gq !== undefined) { e.preventDefault(); readForm(box); groupSearch(box, Number(e.target.dataset.gq), redraw); } };
  box.onchange = (e) => {
    const f = e.target.dataset?.f;
    if (/^s\d+\.groups$/.test(f || "") && e.target.type === "checkbox") box.querySelectorAll(`input[data-f="${f}"]`).forEach((x) => { if (x.value === e.target.value) x.checked = e.target.checked; });
    if (f === "t.type" || f === "t.who" || f === "t.hoursMode" || f === "platform" || /^s\d+\.(type|accountId|mode)$/.test(f)) { readForm(box); fixTrigger(); redraw(); }
  };
  box.onclick = async (e) => {
    const b = e.target.closest("[data-ed]");
    if (!b) return;
    const act = b.dataset.ed, i = Number(b.dataset.i);
    if (act === "close") return closeModal();
    readForm(box);
    if (act === "gsearch") return groupSearch(box, i, redraw);
    if (act === "join") {
      const s = ed.steps[i], g = s._found?.items.find((x) => x.id === b.dataset.gid);
      if (!g || !confirm(`Xin vào group "${g.name}" bằng tài khoản Facebook này?`)) return;
      b.disabled = true;
      try { await api("POST", "/api/mk/groups/join", { accountId: s.accountId, groups: [{ id: g.id, url: g.url }] }); g.asked = true; toast("Đã xếp lượt xin vào group", "ok"); redraw(); }
      catch (err) { toast(err.message, "err"); b.disabled = false; }
      return;
    }
    if (act === "add") { ed.steps.push(blankStep("notify")); return redraw(); }
    if (act === "rm") { ed.steps.splice(i, 1); return redraw(); }
    if (act === "up" && i > 0) { [ed.steps[i - 1], ed.steps[i]] = [ed.steps[i], ed.steps[i - 1]]; return redraw(); }
    if (act === "save") {
      b.disabled = true;
      try {
        const { _ai, ...body } = ed;
        body.steps = body.steps.map(({ _found, _q, ...x }) => x);
        await api(ed.id ? "PUT" : "POST", ed.id ? `/api/workflows/${ed.id}` : "/api/workflows", body);
        if (_ai) window.__wfAiText = "";
        closeModal(); toast("Đã lưu workflow", "ok"); render();
      } catch (err) { toast(err.message, "err"); b.disabled = false; }
    }
  };
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("#wf-root [data-wf]");
  if (!b) return;
  e.preventDefault();
  const act = b.dataset.wf, wid = b.dataset.id;
  try {
    if (act === "duyet") return goto("duyet");
    if (act === "ai") {
      const text = $("#wf-ai-text").value.trim();
      window.__wfAiText = text;
      if (!text) return toast("Gõ mô tả workflow bạn muốn", "err");
      b.disabled = true; const old = b.innerHTML; b.textContent = "AI đang dựng…";
      try {
        const r = await api("POST", "/api/workflows/ai-draft", { prompt: text, platform: curPf() });
        await openEditor({ ...r.draft, _ai: { explain: r.explain, issues: r.issues } });
      } finally { b.disabled = false; b.innerHTML = old; }
      return;
    }
    if (act === "tpl") return openEditor(await api("GET", `/api/workflows/template/${wid}?platform=${curPf()}`));
    if (act === "new") return openEditor({ name: "", platform: curPf(), trigger: { type: "schedule", times: ["08:00"], days: [1, 2, 3, 4, 5, 6] }, steps: [blankStep("notify")], perHour: 20, enabled: false });
    if (act === "edit") return openEditor(items.find((w) => w.id === wid));
    if (act === "toggle") { const w = items.find((x) => x.id === wid); await api("POST", `/api/workflows/${wid}/enabled`, { enabled: !w.enabled }); toast(w.enabled ? "Đã tắt" : "Đã bật", "ok"); }
    if (act === "run") { await api("POST", `/api/workflows/${wid}/run`); toast("Đã xếp lượt chạy thử, kết quả hiện ở Lịch sử chạy", "ok"); setTimeout(render, 4000); }
    if (act === "del") { const w = items.find((x) => x.id === wid); if (!confirm(`Xoá workflow "${w?.name}"? Lịch sử chạy vẫn giữ.`)) return; await api("DELETE", `/api/workflows/${wid}`); toast("Đã xoá", "ok"); }
    render();
  } catch (err) { toast(err.message, "err"); }
});

document.addEventListener("change", async (e) => {
  const el = e.target.closest?.("#wf-root [data-todo='done']");
  if (!el) return;
  try { await api("POST", `/api/workflows/todos/${el.dataset.id}/done`, { done: el.checked }); toast(el.checked ? "Đã đánh dấu xong" : "Đã mở lại việc", "ok"); render(); }
  catch (err) { toast(err.message, "err"); el.checked = !el.checked; }
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("#wf-root [data-todo='del']");
  if (!b) return;
  if (!confirm("Xoá việc này khỏi danh sách?")) return;
  try { await api("DELETE", `/api/workflows/todos/${b.dataset.id}`); render(); } catch (err) { toast(err.message, "err"); }
});

document.addEventListener("input", (e) => { if (e.target.id === "wf-ai-text") window.__wfAiText = e.target.value; });
window.addEventListener("pfchange", () => { if (document.querySelector(".tab.active[data-tab='workflows']")) render(); });

window.__workflows = {
  onTab(tab) {
    clearInterval(timer);
    if (tab !== "workflows") return;
    render();
    timer = setInterval(() => { if (!document.querySelector("#modal-host.open") && !document.querySelector("#wf-root details[open]") && document.activeElement?.id !== "wf-ai-text") render(); }, 15000);
  },
};
