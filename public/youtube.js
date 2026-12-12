/* YouTube: nối Google, số liệu kênh, bình luận, đăng video. */
const { $, api, esc, toast } = window.__app;
const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
const when = (s) => (s ? new Date(s).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const PRIV = { public: "Công khai", unlisted: "Không công khai", private: "Riêng tư", scheduled: "Hẹn giờ" };
const SRC = { SHORTS: "Trang Shorts", YT_SEARCH: "Tìm kiếm YouTube", SUBSCRIBER: "Người đăng ký / trang chủ", RELATED_VIDEO: "Video gợi ý", YT_CHANNEL: "Trang kênh", EXT_URL: "Trang ngoài", NO_LINK_OTHER: "Mở trực tiếp", NOTIFICATION: "Thông báo", PLAYLIST: "Danh sách phát", YT_OTHER_PAGE: "Trang khác của YouTube", HASHTAGS: "Hashtag", SOUND_PAGE: "Trang âm thanh" };
let chSig = "", waitAdd = 0, s = null, view = "today", pc = null, pcIn = {}, upTitle = "", sort = "at", kind = "shorts", file = null, poll = null, setup = false;
const root = () => $("#yt-root");
const ext = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;

/** Đã có mã ứng dụng và ít nhất một kênh: thêm kênh chỉ cần đăng nhập Google thêm một lần. */
function addGuide() {
  return `<section class="card za-card"><h3>Thêm kênh YouTube</h3>
    <ol class="yt-steps">
      <li>Bấm <b>Kết nối với Google</b> bên dưới.</li>
      <li>Chọn <b>tài khoản Google của kênh muốn thêm</b>. Nếu một tài khoản có nhiều kênh (kênh thương hiệu), Google sẽ hỏi chọn kênh: chọn đúng kênh đó.</li>
      <li>Google báo "chưa xác minh ứng dụng": bấm <b>Nâng cao</b> rồi <b>Đi tới SocialAI</b>, <b>tích hết các ô quyền</b>.</li>
    </ol>
    <p class="muted">Dùng lại mã ứng dụng Google đã lưu, không phải tạo lại. Chọn lại một kênh đã nối thì app chỉ làm mới khoá đăng nhập của kênh đó.</p>
    <button class="primary" data-yt="login">Kết nối với Google</button>
    ${waitAdd ? `<p class="hint">Đang chờ bạn đăng nhập ở tab Google…</p>` : ""}</section>`;
}
function chooser() {
  if (!s.channels?.length) return "";
  const opt = (c) => `<option value="${esc(c.id)}" ${c.id === s.active ? "selected" : ""}>${esc(c.title)}${c.subs != null ? ` · ${fmt(c.subs)} người đăng ký` : ""}${c.connected ? "" : " · đã ngắt"}${c.error ? " · lỗi" : ""}</option>`;
  // Ô chọn kênh nằm ở thanh bên (switcher.js); ở đây chỉ còn khi chưa có thanh bên.
  return `<div class="yt-chooser">${window.__accList ? "" : `<label class="field"><span>Kênh đang xem</span><select id="yt-ch" aria-label="Chọn kênh YouTube">${s.channels.map(opt).join("")}</select></label>`}
    <button class="sm ghost" data-yt="add">+ Thêm kênh</button>${s.channels.length > 1 || !s.connected ? `<button class="sm ghost" data-yt="forget">Bỏ kênh này khỏi app</button>` : ""}</div>`;
}
function guide() {
  if (s.hasClient && s.channels?.length && setup !== "client") return addGuide() + `<p class="muted"><a href="#" data-yt="client">Đổi mã ứng dụng Google</a></p>`;
  return `<section class="card za-card"><h3>Nối kênh YouTube</h3>
    <p class="muted">Làm một lần, khoảng 15 phút. Nhớ dùng đúng tài khoản Google của kênh.</p>
    <ol class="yt-steps">
      <li>Mở ${ext("https://console.cloud.google.com/projectcreate", "Google Cloud")}, đặt tên <b>SocialAI</b>, bấm <b>Tạo</b>.</li>
      <li>Bật 2 dịch vụ: ${ext("https://console.cloud.google.com/apis/library/youtube.googleapis.com", "YouTube Data API v3")} và ${ext("https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com", "YouTube Analytics API")}. Mỗi trang bấm <b>Bật</b> (Enable).</li>
      <li>Mở ${ext("https://console.cloud.google.com/auth/overview", "trang đăng nhập Google")}, bấm <b>Bắt đầu</b>. Tên: SocialAI. Đối tượng: <b>Bên ngoài</b> (External).</li>
      <li>Vào ${ext("https://console.cloud.google.com/auth/audience", "Đối tượng")}, bấm <b>Xuất bản ứng dụng</b> (Publish app). Nếu bỏ qua, 7 ngày phải nối lại một lần.</li>
      <li>Vào ${ext("https://console.cloud.google.com/auth/clients", "Ứng dụng")}, bấm <b>Tạo</b>, chọn loại <b>Ứng dụng máy tính</b> (Desktop app). Chép 2 mã vào đây.</li>
    </ol>
    <form id="yt-client" class="tg-form" autocomplete="off">
      <label class="field"><span>Mã ứng dụng (Client ID)</span><input name="clientId" placeholder="….apps.googleusercontent.com" spellcheck="false" required></label>
      <label class="field"><span>Mã bí mật (Client secret)</span><input name="clientSecret" type="password" spellcheck="false" required></label>
      <button class="primary">Lưu mã</button>${s.hasClient ? ` <span class="pill ok">Đã lưu mã</span>` : ""}
    </form>
    <h4>Bước cuối</h4>
    <p class="muted">Google sẽ báo "chưa xác minh ứng dụng" vì đây là ứng dụng của riêng bạn. Bấm <b>Nâng cao</b> rồi <b>Đi tới SocialAI</b>. Chọn đúng kênh và <b>tích hết các ô quyền</b>.</p>
    <button class="primary" data-yt="login" ${s.hasClient ? "" : "disabled"}>Kết nối với Google</button>
    <p class="hint">Mã và khoá đăng nhập chỉ lưu trên máy này. Bạn ngắt kết nối lúc nào cũng được.</p></section>`;
}

const vnum = (n) => String(n).replace(".", ",");
const rate = (v) => (v.stats?.views >= 1000 ? Math.round((v.stats.subscribersGained / v.stats.views) * 1e5) / 100 : null);
const dm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const range = () => (s.byDay.length ? `${dm(s.byDay[0].day)}–${dm(s.byDay.at(-1).day)}` : "28 ngày");
function kpis() {
  const sum = (k) => s.byDay.reduce((t, r) => t + Number(r[k] || 0), 0);
  const k = (l, v) => `<div class="st-kpi"><span class="st-kpi-lbl">${l}</span><b>${v}</b></div>`;
  return `<div class="st-kpis">${k("Người đăng ký", fmt(s.channel?.subs))}${k("Tổng lượt xem", fmt(s.channel?.views))}${s.byDay.length ? k(`Giờ xem ${range()}`, fmt(Math.round(sum("estimatedMinutesWatched") / 60))) + k(`Đăng ký tăng ${range()}`, fmt(sum("subscribersGained") - sum("subscribersLost"))) : k("Số video", fmt(s.channel?.videos))}</div>`;
}

function videos() {
  const val = { at: (v) => Date.parse(v.at), views: (v) => v.views, gain: (v) => v.gain ?? -1, keep: (v) => v.stats?.averageViewPercentage ?? -1, conv: (v) => rate(v) ?? -1 }[sort];
  const KIND = {
    shorts: ["Shorts", (v) => v.privacy === "public" && v.sec <= 180],
    long: ["Video dài", (v) => v.privacy === "public" && v.sec > 180],
    scheduled: ["Đã hẹn giờ", (v) => v.privacy === "scheduled"],
    hidden: ["Riêng tư / không công khai", (v) => v.privacy === "private" || v.privacy === "unlisted"],
  };
  const kb = Object.entries(KIND).map(([k, [l, f]]) => `<button class="sm ${kind === k ? "primary" : "ghost"}" data-yt-kind="${k}">${l} (${s.videos.filter(f).length})</button>`).join("");
  const dur = (x) => (x < 60 ? `${Math.round(x)} giây` : `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, "0")}`);
  const list = s.videos.filter(KIND[kind][1]).sort((a, b) => val(b) - val(a));
  const b = (k, l) => `<button class="sm ${sort === k ? "primary" : "ghost"}" data-yt-sort="${k}">${l}</button>`;
  return `<div class="yt-bar yt-kinds">${kb}</div><div class="yt-bar"><span class="muted">Xếp theo</span>${b("at", "Mới nhất")}${b("views", "Nhiều lượt xem")}${b("gain", "Đang tăng nhanh")}${b("keep", "Giữ chân tốt")}${b("conv", "Kéo đăng ký tốt")}</div>
    <div class="card yt-scroll"><table class="yt-tbl"><thead><tr><th>Video</th><th>Lượt xem</th><th title="So với lần ghi của ngày trước">Tăng</th><th>Thích</th><th>Bình luận</th><th>Giữ chân</th><th>Xem TB</th><th title="Người đăng ký mới trên 1.000 lượt xem, cùng khoảng ngày với Giữ chân">Đăng ký / 1.000 xem</th></tr></thead><tbody>
    ${list.map((v) => `<tr><td><div class="yt-v">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ""}<div>${ext(`https://www.youtube.com/watch?v=${esc(v.id)}`, esc(v.title))}<small>${when(v.at)}${v.sec ? ` · ${dur(v.sec)}` : ""}${v.privacy !== "public" ? ` · ${PRIV[v.privacy] || esc(v.privacy)}` : ""} · <button class="link sm" data-yt="rename" data-vid="${esc(v.id)}">Đổi tiêu đề</button></small></div></div></td>
      <td>${fmt(v.views)}</td><td>${v.gain == null ? "—" : (v.gain > 0 ? "+" : "") + fmt(v.gain)}</td><td>${fmt(v.likes)}</td><td>${fmt(v.comments)}</td><td>${v.stats ? Math.round(v.stats.averageViewPercentage) + "%" : "—"}</td><td>${v.stats ? dur(v.stats.averageViewDuration) : "—"}</td><td>${v.stats ? `${rate(v) == null ? "—" : vnum(rate(v))}<small class="muted"> · ${fmt(v.stats.subscribersGained)} người</small>` : "—"}</td></tr>`).join("") || `<tr><td colspan="8"><div class="empty">Chưa có video</div></td></tr>`}
    </tbody></table></div><p class="muted">Lượt xem, Thích, Bình luận: số lúc đồng bộ. Giữ chân, Xem TB, Đăng ký: ${range()}, video mới hơn sẽ hiện "—"; tỉ lệ đăng ký chỉ tính khi video có từ 1.000 lượt xem trong khoảng đó. Giữ chân trên 100% nghĩa là nhiều người xem lại. Cột Tăng bắt đầu có số từ ngày đồng bộ thứ hai.</p>`;
}

function growth() {
  const max = Math.max(1, ...s.byDay.map((r) => r.views)), total = Math.max(1, s.traffic.reduce((t, r) => t + r.views, 0));
  return `<div class="card mb"><h3 class="st-h">Lượt xem ${range()}: ${fmt(s.byDay.reduce((t, r) => t + r.views, 0))}</h3><p class="muted">Google chỉ trả số theo ngày sau 2–3 ngày, nên chưa có những ngày gần nhất.</p>${s.byDay.length ? `<div class="st-cols">${s.byDay.map((r) => `<div class="st-col" title="${r.day}: ${fmt(r.views)} lượt xem"><span class="st-stack"><span class="st-seg" style="height:${(r.views / max) * 100}%;background:#C4302B"></span></span><span class="st-col-lbl">${r.day.slice(8)}</span></div>`).join("")}</div>` : `<div class="empty">Chưa có số liệu chuyên sâu</div>`}</div>
    <div class="card mb"><h3 class="st-h">Người xem đến từ đâu</h3>${s.traffic.map((r) => `<div class="st-bar-row"><span class="st-bar-lbl">${esc(SRC[r.insightTrafficSourceType] || r.insightTrafficSourceType)}</span><span class="st-bar-track"><span class="st-bar" style="width:${(r.views / total) * 100}%;background:#C4302B"></span></span><span class="st-bar-val">${r.views / total < 0.01 ? "dưới 1" : Math.round((r.views / total) * 100)}%</span></div>`).join("") || `<div class="empty">Chưa có số liệu</div>`}</div>`;
}

const GO = { hot: ["ideas", "Lấy ý tưởng"], followup: ["videos", "Xem số video"], subs: ["convert", "Xem chuyển đổi"], comments: ["comments", "Mở bình luận"], schedule: ["upload", "Đăng video"], formula: ["check", "Kiểm tra kịch bản"], sync: ["sync", "Đồng bộ"], learn: ["learn", "Học lại ngay"] };
function convertView(c) {
  if (!c || !c.best.length) return "";
  const li = (v) => `<li>${ext(`https://www.youtube.com/watch?v=${esc(v.id)}`, esc(v.title))}<small><b>${vnum(v.rate)}</b> người / 1.000 lượt xem · ${fmt(v.subs)} người từ ${fmt(v.views)} lượt xem</small></li>`;
  return `<section class="card mb" id="yt-convert"><h3 class="st-h">Lượt xem thành người đăng ký</h3><p class="muted">Cả kênh ${range()}: <b>${vnum(c.avg)}</b> người đăng ký mới trên 1.000 lượt xem. Video nhiều lượt xem chưa chắc kéo được nhiều người đăng ký.</p>
    <div class="st-grid"><div><h4>Kéo đăng ký tốt nhất</h4><ol class="yt-conv">${c.best.map(li).join("")}</ol></div>${c.worst.length ? `<div><h4>Kéo đăng ký kém nhất</h4><ol class="yt-conv">${c.worst.map(li).join("")}</ol></div>` : ""}</div>
    <p class="muted">Xem lại 3 giây đầu và câu kết của nhóm tốt nhất rồi dùng lại cho video tới. Chỉ tính Shorts 90 ngày có từ 1.000 lượt xem trong ${range()}.</p></section>`;
}
function todayView() {
  const t = s.today;
  if (!t) return `<div class="card"><div class="empty">Chưa có số liệu. Bấm Đồng bộ ngay.</div></div>`;
  const g = t.goal, pct = Math.min(100, (g.subs / g.target) * 100);
  const todo = t.todo.map((x, i) => `<li><span class="yt-n">${i + 1}</span><div><b>${esc(x.text)}</b><small>${esc(x.why)}</small></div>${GO[x.kind] ? `<button class="sm" data-yt="go" data-go="${GO[x.kind][0]}">${GO[x.kind][1]}</button>` : ""}</li>`).join("");
  const hot = t.hot.map((v) => `<div class="yt-hot">${v.thumb ? `<img src="${esc(v.thumb)}" alt="">` : ""}<div>${ext(`https://www.youtube.com/watch?v=${esc(v.id)}`, esc(v.title))}<small>${fmt(v.views)} lượt xem · gấp ${vnum(v.times)} lần mức thường${v.gain > 0 ? ` · +${fmt(v.gain)} so với hôm qua` : ""}</small></div></div>`).join("") || `<div class="empty">Chưa có video nào bùng lên.</div>`;
  const side = (x, on) => `<span class="${on ? "yt-win" : ""}">${esc(x.label)}<b>${x.n ? fmt(x.median) : "—"}</b><small>${x.n} video</small></span>`;
  const formula = t.formula.map((f) => `<div class="yt-f"><b>${f.name}</b>${side(f.a, f.win === "a")}${side(f.b, f.win === "b")}<small>${f.win ? `Hơn ${vnum(f.ratio)} lần` : f.enough ? "Gần như nhau" : "Chưa đủ video"}</small></div>`).join("");
  const ideas = (s.ideas?.items || []).map((x) => `<div class="yt-idea ${x.posted ? "posted" : x.status}" data-idea="${esc(x.id)}"><b>${esc(x.title)}</b>${x.experiment ? ` <span class="pill" title="Bộ não cố ý thử điều sổ tay chưa có, để học thêm">Thử nghiệm</span>` : ""}
    <p><span>3 giây đầu</span>${esc(x.hook)}</p><p><span>Vì sao</span>${esc(x.same)}<small>Dựa vào "${esc(x.base.title)}": ${fmt(x.base.views)} lượt xem${x.base.keep ? `, giữ chân ${x.base.keep}%` : ""}</small></p><p><span>Cần kiểm chứng</span>${esc(x.check)}</p>
    ${x.dup ? `<div class="err">Có thể trùng: ${esc(x.dup)}</div>` : ""}
    <div class="row">${x.posted ? `<span class="pill ok">${x.posted.privacy === "scheduled" ? "Đã hẹn giờ" : "Đã đăng"}</span>${ext(`https://www.youtube.com/watch?v=${esc(x.posted.id)}`, esc(x.posted.title))}` : x.status === "picked" ? `<span class="pill ok">Sẽ làm</span><button class="sm" data-yt="use">Kiểm tra kịch bản</button><button class="sm ghost" data-yt="idea" data-st="new">Bỏ chọn</button>` : x.status === "skipped" ? `<span class="muted">Đã bỏ qua</span><button class="sm ghost" data-yt="idea" data-st="new">Lấy lại</button>` : `<button class="sm primary" data-yt="idea" data-st="picked">Sẽ làm</button><button class="sm ghost" data-yt="idea" data-st="skipped">Bỏ qua</button>`}</div></div>`).join("");
  return `<section class="card mb"><h3 class="st-h">Việc nên làm</h3>${todo ? `<ol class="yt-todo">${todo}</ol>` : `<div class="empty">Hôm nay không có việc gấp.</div>`}</section>
    <div class="st-grid mb"><section class="card"><h3 class="st-h">Video đang bùng</h3>${hot}<p class="muted">Mức thường của kênh: ${fmt(t.base)} lượt xem một Shorts (90 ngày).</p></section>
    <section class="card"><h3 class="st-h">Đường tới ${fmt(g.target)} người đăng ký</h3><div class="yt-goal"><b>${fmt(g.subs)}</b> <span class="muted">còn ${fmt(g.left)}</span></div><div class="yt-prog" role="progressbar" aria-valuenow="${g.subs}" aria-valuemin="0" aria-valuemax="${g.target}"><i style="width:${pct}%"></i></div>
      <p class="muted">${range()}: ${g.net >= 0 ? "tăng" : "giảm"} ${fmt(Math.abs(g.net))} người. Cứ 1.000 lượt xem thêm ${vnum(g.perThousand)} người. ${g.left ? (g.eta ? `Giữ tốc độ này, cần khoảng ${fmt(g.eta)} ngày nữa.` : "Chưa ước tính được ngày đạt.") : "Đã đạt!"}</p><p class="muted">Đây mới là một điều kiện kiếm tiền. Xem đủ điều kiện trong ${ext("https://studio.youtube.com", "YouTube Studio")}.</p></section></div>
    ${convertView(t.convert)}
    <section class="card mb" id="yt-ideas"><h3 class="st-h">3 ý tưởng hôm nay</h3><div class="row"><button class="primary sm" data-yt="ideas">${ideas ? "Lấy 3 ý tưởng khác" : "Lấy 3 ý tưởng"}</button>${s.ideas ? `<span class="muted">Tạo lúc ${when(s.ideas.at)}</span>` : ""}</div><div class="yt-ideas3">${ideas}</div></section>
    ${learnView()}
    <section class="card mb"><h3 class="st-h">Công thức thắng</h3><p class="muted">Lượt xem ở mức giữa, Shorts 90 ngày, bỏ video dưới 3 ngày. Đây là dấu hiệu để thử, chưa chắc là nguyên nhân.</p>${formula}${t.animals.length ? `<p class="muted">Con vật xem nhiều: ${t.animals.map((a) => `${esc(a.name)} ${fmt(a.median)}${a.n === 1 ? " (1 video)" : ""}`).join(" · ")}</p>` : ""}</section>
    ${precheck()}`;
}
/** Não YouTube: sổ tay bài học rút từ kết quả video (lượt xem + người đăng ký), Claude viết, bạn xoá được quy tắc sai. */
function learnView() {
  const pb = s.brain?.playbook;
  const CF = { cao: ["ok", "Chắc"], vua: ["", "Khá chắc"], thap: ["", "Chưa chắc"] };
  const head = `<div class="row"><button class="sm" data-yt="learn">Học lại ngay</button><span class="muted">${pb ? `học ${when(pb.at)} · ${pb.eligible} video đủ số liệu${pb.ai ? ` · ${pb.ai === "claude" ? "Claude" : esc(pb.ai)}` : ""} · tự học lại mỗi tuần` : "chưa học lần nào"}</span></div>`;
  const body = !pb ? `<p class="muted">Mỗi lần đồng bộ, app lưu số liệu từng video vào MongoDB (lượt xem sau 2 ngày, 7 ngày, 28 ngày; người đăng ký mới; giữ chân). Claude chấm video so với mức thường của kênh rồi rút thành quy tắc ở đây; 3 ý tưởng hôm nay sẽ làm theo sổ tay.</p>`
    : `${pb.error ? `<div class="err">Lần học gần nhất lỗi: ${esc(pb.error)}</div>` : ""}${pb.progress?.text ? `<p><b>Tiến bộ:</b> ${esc(pb.progress.text)}</p>` : ""}${pb.summary ? `<p>${esc(pb.summary)}</p>` : ""}${pb.note ? `<p class="muted">${esc(pb.note)}</p>` : ""}
    ${pb.rules.length ? `<ul class="fg-rules">${pb.rules.map((r) => `<li><span class="pill ${CF[r.confidence]?.[0] || ""}">${CF[r.confidence]?.[1] || ""}</span> ${esc(r.text)}${r.evidence ? ` <span class="muted">— ${esc(r.evidence)}</span>` : ""} <button class="sm ghost" data-yt="rule-del" data-text="${esc(r.text)}" title="Quy tắc sai: xoá và không học lại">✕</button></li>`).join("")}</ul>` : ""}
    ${s.brain.blocked ? `<p class="muted">${s.brain.blocked} quy tắc bạn đã xoá sẽ không được học lại.</p>` : ""}`;
  return `<section class="card mb"><h3 class="st-h">📒 Não kênh: đã học được</h3>${head}${body}</section>`;
}
const opt = (name, list) => list.map(([v, l]) => `<option value="${v}" ${pcIn[name] === v ? "selected" : ""}>${l}</option>`).join("");
function precheck() {
  const ic = { ok: "Ổn", warn: "Để ý", bad: "Phải sửa", check: "Cần tìm nguồn", wrong: "Có thể sai" }, cl = { ok: "ok", warn: "warn", check: "warn", bad: "bad", wrong: "bad" };
  const row = (lv, a, b = "") => `<div class="yt-ck"><span class="pill ${cl[lv]}">${ic[lv]}</span><div>${esc(a)}${b ? `<small>${esc(b)}</small>` : ""}</div></div>`;
  return `<section class="card" id="yt-check"><h3 class="st-h">Kiểm tra trước khi đăng</h3><form id="yt-pc" class="tg-form">
    <label class="field"><span>Tiêu đề</span><input name="title" value="${esc(pcIn.title || "")}" required></label>
    <label class="field"><span>Lời đọc / kịch bản</span><textarea name="script" rows="5" required>${esc(pcIn.script || "")}</textarea></label>
    <div class="row"><label class="field"><span>Nguồn hình</span><select name="media">${opt("media", [["", "Chọn…"], ["ai", "AI tạo"], ["own", "Tự quay"], ["licensed", "Có giấy phép"], ["other", "Lấy từ người khác"]])}</select></label>
    <label class="field"><span>Nguồn nhạc</span><select name="music">${opt("music", [["", "Chọn…"], ["none", "Không dùng nhạc"], ["library", "Thư viện YouTube"], ["licensed", "Có giấy phép"], ["other", "Nhạc của người khác"]])}</select></label></div>
    <label class="yt-check"><input name="realistic" type="checkbox" ${pcIn.realistic ? "checked" : ""}> Có cảnh AI trông như thật</label>
    <button class="primary">Kiểm tra</button></form>
    ${pc ? `<div class="yt-pcr"><p><b>${pc.blocked ? "Có chỗ phải sửa trước khi đăng" : "Không thấy lỗi nặng"}</b></p>${pc.rules.map((r) => row(r.level, r.text)).join("")}${pc.facts.map((f) => row(f.verdict, f.claim, f.note)).join("")}${row(pc.hook.level, `Mở đầu: ${pc.hook.note}`, pc.betterHook ? `Thử: ${pc.betterHook}` : "")}${pc.risk ? row("warn", `Rủi ro: ${pc.risk}`) : ""}<p class="muted">${pc.ai ? `Não kiểm tra bằng ${pc.ai === "claude" ? "Claude" : esc(pc.ai)}, đối chiếu sổ tay của kênh. ` : ""}${pc.seconds ? `Lời đọc khoảng ${pc.seconds} giây. ` : ""}AI không tra mạng. Chữ "Ổn" không có nghĩa là đã xác minh; hãy tự tìm nguồn cho các điều quan trọng.</p><button class="sm" data-yt="toup">Chuyển sang Đăng video</button></div>` : ""}</section>`;
}

function comments() {
  const list = s.comments.filter((c) => !c.mine);
  const title = (v) => s.videos.find((x) => x.id === v)?.title || "";
  return list.map((c) => `<div class="card yt-cm" data-cm="${esc(c.id)}"><div><b>${esc(c.author)}</b> <small class="muted">${when(c.at)} · ${esc(title(c.videoId))}</small> ${c.replies.some((r) => r.mine) ? `<span class="pill ok">Đã trả lời</span>` : ""}</div>
    <p>${esc(c.text)}</p>${c.replies.map((r) => `<div class="yt-rp"><b>${esc(r.mine ? "Bạn" : r.author)}</b> ${esc(r.text)}</div>`).join("")}
    <textarea rows="2" placeholder="Viết câu trả lời…" aria-label="Câu trả lời"></textarea><div class="row"><button class="sm" data-yt="ai">AI gợi ý</button><button class="sm primary" data-yt="reply">Gửi trả lời</button>${ext(`https://www.youtube.com/watch?v=${esc(c.videoId)}&lc=${esc(c.id)}`, "Mở trên YouTube")}</div></div>`).join("") || `<div class="card"><div class="empty">Chưa có bình luận của người xem</div></div>`;
}

const UPST = { ok: "Xong", failed: "Lỗi", running: "Đang tải lên…", waiting: "Chờ extension mở Studio…", filled: "Đã sẵn trong Studio — chờ bạn bấm Đăng" };
function upload() {
  return `<form id="yt-up" class="card tg-form"><h3>Đăng video</h3>
    <div class="alert warn">Hai cách đăng:<br><b>Đăng lên YouTube</b>: app tự tải lên qua Google. Ứng dụng Google chưa được duyệt thì video có thể bị khoá ở <b>Riêng tư</b>.<br><b>Đăng qua Chrome (YouTube Studio)</b>: extension mở Studio trong Chrome của bạn, gắn video và điền sẵn chữ; bạn tự chọn chế độ hiển thị và bấm Đăng. Chrome phải đăng nhập đúng tài khoản Google của kênh <b>${esc(s.channel?.title || "")}</b>. Từ khoá, giờ hẹn và Ai xem được thì chọn trong Studio.</div>
    <label class="field"><span>Tệp video (tối đa 2GB; Shorts thì quay dọc, dưới 3 phút)</span><input name="file" type="file" accept="video/*" required></label>
    <label class="field"><span>Tiêu đề (tối đa 100 ký tự)</span><input name="title" maxlength="100" value="${esc(upTitle)}" required></label>
    <label class="field"><span>Mô tả</span><textarea name="description" rows="4"></textarea></label>
    <label class="field"><span>Từ khoá, cách nhau bằng dấu phẩy</span><input name="tags"></label>
    <label class="field"><span>Ai xem được</span><select name="privacy"><option value="private">Riêng tư</option><option value="unlisted">Không công khai (có link mới xem)</option><option value="public">Công khai</option></select></label>
    <label class="field"><span>Hẹn giờ công khai (bỏ trống nếu không hẹn)</span><input name="publishAt" type="datetime-local"></label>
    ${s.brain?.nextAt ? `<div class="row"><button type="button" class="sm" data-yt="slot">Dùng giờ não gợi ý: ${when(s.brain.nextAt)}</button><span class="muted">${esc([s.brain.slot?.hourLabel, ...(s.brain.slot?.days || []).map((d) => d.label)].filter(Boolean).join(", "))} đang tốt nhất theo sổ tay</span></div>` : ""}
    <label class="yt-check"><input name="madeForKids" type="checkbox"> Video dành cho trẻ em</label>
    <label class="yt-check"><input name="synthetic" type="checkbox" ${pcIn.realistic ? "checked" : ""}> Gắn nhãn: có nội dung AI trông như thật</label>
    <div class="row"><button class="primary">Đăng lên YouTube</button><button class="primary" data-via="studio">Đăng qua Chrome (YouTube Studio)</button></div></form>
    ${s.uploads.length ? `<div class="card"><h3 class="st-h">Đã đăng gần đây</h3>${s.uploads.map((u) => `<div class="yt-upl"><b>${esc(u.title)}</b> <span class="pill ${u.status === "ok" || u.status === "filled" ? "ok" : u.status === "failed" ? "bad" : ""}">${UPST[u.status] || "Đang tải lên…"}</span> ${u.url ? ext(esc(u.url), "Mở") : ""}${u.status === "waiting" ? `<small class="muted">Extension sẽ mở YouTube Studio trong Chrome trong khoảng 30 giây. Chrome phải đang mở và có extension SocialAI.</small>` : ""}${u.status === "filled" ? `<small class="muted">Vào tab YouTube Studio vừa mở: bấm Tiếp, chọn Ai xem được rồi bấm Đăng.${u.warn ? ` Lưu ý: ${esc(u.warn)}.` : ""}</small>` : ""} ${u.status === "ok" && u.want === "public" && u.privacy !== "public" ? `<span class="err">Google để ở ${PRIV[u.privacy] || esc(u.privacy)}</span>` : ""}${u.error ? `<div class="err">${esc(u.error)}</div>` : ""}</div>`).join("")}</div>` : ""}`;
}

function render() {
  const pf = $("#yt-pc");
  if (pf && !pf.dataset.stale) { const f = new FormData(pf); pcIn = { ...Object.fromEntries(f), realistic: !!f.get("realistic") }; }
  const r = root();
  if (!r) return;
  if (!s) { r.innerHTML = `<div class="empty">Đang tải…</div>`; return; }
  const err = s.error ? `<div class="alert err">${esc(s.error)}</div>` : "";
  if (!s.connected || setup) { r.innerHTML = chooser() + err + (!s.connected && s.channels?.length && !setup ? `<div class="alert warn">Kênh này đã ngắt kết nối. Số liệu cũ vẫn giữ; nối lại bằng cách đăng nhập đúng kênh này.</div>` : "") + guide() + (setup && s.connected ? `<button class="ghost" data-yt="back">Quay lại</button>` : ""); return; }
  const t = (k, l) => `<button class="sm ${view === k ? "primary" : "ghost"}" data-yt-view="${k}">${l}</button>`;
  r.innerHTML = `${chooser()}${err}${s.missing ? `<div class="alert warn">Còn thiếu ${s.missing} quyền. Bấm Kết nối lại và tích hết các ô.</div>` : ""}${s.warnings.map((w) => `<div class="alert warn">${esc(w)}</div>`).join("")}
    <div class="yt-head"><div><b>${esc(s.channel?.title || "Kênh YouTube")}</b> <span class="muted">${esc(s.channel?.handle || "")}</span><small class="muted">${s.syncing ? "Đang đồng bộ…" : s.syncedAt ? `Cập nhật ${when(s.syncedAt)} · tự cập nhật 6 giờ một lần` : "Chưa đồng bộ"}</small></div>
      <div class="row"><button class="sm" data-yt="sync" ${s.syncing ? "disabled" : ""}>Đồng bộ ngay</button><button class="sm ghost" data-yt="setup">Kết nối lại</button><button class="sm ghost" data-yt="off">Ngắt kênh này</button></div></div>
    ${kpis()}<div class="yt-bar">${t("today", "Hôm nay nên làm gì")}${t("videos", "Video")}${t("growth", "Tăng trưởng")}${t("comments", `Bình luận (${s.comments.filter((c) => !c.mine && !c.replies.some((x) => x.mine)).length} chưa trả lời)`)}${t("upload", "Đăng video")}</div>
    <div id="yt-body">${{ today: todayView, videos, growth, comments, upload }[view]()}</div>`;
}

const typing = () => [...(root()?.querySelectorAll("textarea, #yt-up input, #yt-pc input, #yt-client input") || [])].some((e) => (e.type === "checkbox" ? e.checked : e.value));
async function load({ quiet = false } = {}) {
  try {
    s = await api("GET", "/api/youtube");
    if (!quiet || !typing()) render();
    // Danh sách kênh hoặc kênh đang chọn đổi (thêm/bỏ/nối lại): báo ô chọn ở thanh bên dựng lại.
    const sig = JSON.stringify([s.active, (s.channels || []).map((c) => [c.id, c.title, c.connected])]);
    if (sig !== chSig) { if (chSig) window.dispatchEvent(new CustomEvent("ytchannels")); chSig = sig; }
  } catch (e) { if (!quiet) toast(e.message, "bad"); }
  clearTimeout(poll);
  if (waitAdd && (Date.now() > waitAdd.until || s?.channels?.length > waitAdd.n || s?.active !== waitAdd.active || s?.connectedAt !== waitAdd.at)) { waitAdd = 0; setup = false; render(); }
  if ($(".tab.active[data-tab='youtube']") && (waitAdd || !s?.connected || s.syncing || s.channels?.some((c) => c.syncing) || s.uploads.some((u) => u.status === "running" || u.status === "waiting"))) poll = setTimeout(() => load({ quiet: true }), 4000);
}

async function click(e) {
  const v = e.target.closest("[data-yt-view]"), so = e.target.closest("[data-yt-sort]"), kd = e.target.closest("[data-yt-kind]"), b = e.target.closest("[data-yt]");
  if (v) { view = v.dataset.ytView; return render(); }
  if (kd) { kind = kd.dataset.ytKind; return render(); }
  if (so) { sort = so.dataset.ytSort; return render(); }
  if (!b) return;
  const act = b.dataset.yt, card = b.closest("[data-cm]"), box = card?.querySelector("textarea");
  if (act === "setup" || act === "back" || act === "add") { setup = act !== "back"; return render(); }
  if (act === "client") { e.preventDefault(); setup = "client"; return render(); }
  if (act === "forget") {
    const c = s.channels.find((x) => x.id === s.active);
    if (!confirm(`Bỏ kênh "${c?.title || ""}" khỏi app? Khoá đăng nhập bị thu hồi và số liệu đã lưu của kênh này bị xoá. Video trên YouTube không bị ảnh hưởng.`)) return;
    try { await api("POST", "/api/youtube/forget", { id: s.active }); pc = null; toast("Đã bỏ kênh", "ok"); load(); } catch (err) { toast(err.message, "bad"); }
    return;
  }
  if (act === "go") {
    const go = b.dataset.go;
    if (go === "ideas") return $("#yt-ideas").scrollIntoView({ behavior: "smooth" });
    if (go === "sync") return $("[data-yt=sync]").click();
    if (go === "learn") return $("[data-yt=learn]").click();
    if (go === "convert") return $("#yt-convert")?.scrollIntoView({ behavior: "smooth" });
    if (go === "check") return $("#yt-check").scrollIntoView({ behavior: "smooth" });
    if (go === "videos") { sort = "at"; kind = "shorts"; }
    view = go;
    return render();
  }
  if (act === "toup") { upTitle = pcIn.title || ""; view = "upload"; return render(); }
  const idea = b.closest("[data-idea]")?.dataset.idea;
  if (act === "use") { const x = s.ideas.items.find((y) => y.id === idea); const f = new FormData($("#yt-pc")); pcIn = { ...Object.fromEntries(f), realistic: !!f.get("realistic"), title: x.title }; $("#yt-pc").dataset.stale = "1"; pc = null; render(); return $("#yt-check").scrollIntoView({ behavior: "smooth" }); }
  if (act === "rename") {
    const v = s.videos.find((x) => x.id === b.dataset.vid), t = prompt("Tiêu đề mới (tối đa 100 ký tự). Đổi xong sẽ hiện công khai trên YouTube.", v?.title || "");
    if (!t || t.trim() === v?.title) return;
    try { await api("PATCH", `/api/youtube/videos/${v.id}`, { title: t }); toast("Đã đổi tiêu đề", "ok"); load(); } catch (err) { toast(err.message, "bad"); }
    return;
  }
  if (act === "slot") { const i = b.closest("form")?.querySelector("[name=publishAt]"), t = new Date(s.brain.nextAt); if (i) i.value = new Date(t - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); return; }
  if (act === "off" && !confirm(`Ngắt kênh "${s.channel?.title || ""}" khỏi Google? Số liệu đã lưu vẫn giữ, các kênh khác không bị ảnh hưởng.`)) return;
  if (act === "reply" && (!box.value.trim() || !confirm("Gửi câu trả lời này công khai lên YouTube?"))) return;
  const win = act === "login" ? window.open("", "_blank") : null;
  b.disabled = true;
  try {
    if (act === "login") { const { url } = await api("POST", "/api/youtube/login", {}); waitAdd = { n: s.channels?.length || 0, active: s.active, at: s.connectedAt, until: Date.now() + 5 * 60_000 }; render(); if (win) { win.opener = null; win.location = url; } else location.href = url; load({ quiet: true }); }
    if (act === "sync") { await api("POST", "/api/youtube/sync", {}); toast("Đã đồng bộ", "ok"); load(); }
    if (act === "off") { await api("POST", "/api/youtube/disconnect", {}); load(); }
    if (act === "ideas") { b.textContent = "AI đang nghĩ…"; await api("POST", "/api/youtube/ideas", {}); load(); }
    if (act === "idea") { await api("PATCH", `/api/youtube/ideas/${idea}`, { status: b.dataset.st }); load(); }
    if (act === "learn") { b.textContent = "Claude đang học…"; const r = await api("POST", "/api/youtube/brain/learn", {}); toast(r.playbook?.note || `Sổ tay có ${r.playbook?.rules.length || 0} quy tắc`, "ok"); load(); }
    if (act === "rule-del") { if (!confirm("Xoá quy tắc này khỏi sổ tay? Bộ não sẽ không học lại quy tắc này.")) { b.disabled = false; return; } await api("POST", "/api/youtube/brain/rules/remove", { text: b.dataset.text }); toast("Đã xoá quy tắc", "ok"); load(); }
    if (act === "ai") box.value = (await api("POST", `/api/youtube/comments/${card.dataset.cm}/suggest`, {})).text;
    if (act === "reply") { await api("POST", `/api/youtube/comments/${card.dataset.cm}/reply`, { text: box.value }); toast("Đã trả lời", "ok"); load(); }
  } catch (err) { win?.close(); toast(err.message, "bad"); if (act === "ideas" || act === "sync" || act === "learn") load(); }
  b.disabled = false;
}

async function submit(e) {
  e.preventDefault();
  const studio = e.target.id === "yt-up" && e.submitter?.dataset.via === "studio";
  const f = new FormData(e.target), btn = e.submitter?.matches("button.primary") ? e.submitter : e.target.querySelector("button.primary"), label = btn.textContent;
  btn.disabled = true;
  try {
    if (e.target.id === "yt-client") {
      await api("POST", "/api/youtube/client", { clientId: f.get("clientId"), clientSecret: f.get("clientSecret") });
      e.target.reset();
      toast("Đã lưu mã. Giờ bấm Kết nối với Google", "ok");
      return await load();
    }
    if (e.target.id === "yt-pc") {
      pcIn = Object.fromEntries(f); pcIn.realistic = !!f.get("realistic");
      btn.textContent = "AI đang soát…";
      pc = await api("POST", "/api/youtube/precheck", pcIn);
      if (view === "today") { render(); $(".yt-pcr").scrollIntoView({ behavior: "smooth", block: "nearest" }); }
      return;
    }
    file = f.get("file");
    const at = f.get("publishAt");
    if (studio) {
      btn.textContent = "Đang chuẩn bị tệp…";
      const r = await fetch("/api/youtube/file", { method: "POST", headers: { "content-type": file.type || "video/mp4" }, body: file });
      const up = await r.json();
      if (!r.ok) throw new Error(up.error);
      await api("POST", "/api/youtube/studio", { fileId: up.fileId, type: up.type, name: file.name, title: f.get("title"), description: f.get("description"), madeForKids: !!f.get("madeForKids"), synthetic: !!f.get("synthetic") });
      toast("Đã gửi sang extension. Chrome sẽ mở YouTube Studio trong khoảng 30 giây", "ok");
      e.target.reset();
      return await load();
    }
    if ((f.get("privacy") === "public" || at) && !confirm(at ? "Video sẽ tự công khai vào giờ đã hẹn. Đăng?" : "Đăng CÔNG KHAI video này lên YouTube?")) return;
    btn.textContent = "Đang chuẩn bị tệp…";
    const r = await fetch("/api/youtube/file", { method: "POST", headers: { "content-type": file.type || "video/mp4" }, body: file });
    const up = await r.json();
    if (!r.ok) throw new Error(up.error);
    await api("POST", "/api/youtube/publish", { fileId: up.fileId, type: up.type, title: f.get("title"), description: f.get("description"), tags: f.get("tags"), privacy: f.get("privacy"), publishAt: at ? new Date(at).toISOString() : "", madeForKids: !!f.get("madeForKids"), synthetic: !!f.get("synthetic") });
    toast("Đang tải video lên YouTube", "ok");
    e.target.reset();
    await load();
  } catch (err) { toast(err.message, "bad"); } finally { btn.disabled = false; if (e.target.id === "yt-up" || e.target.id === "yt-pc") btn.textContent = label; }
}

async function change(e) {
  if (e.target.id !== "yt-ch") return;
  e.target.disabled = true;
  try { s = await api("POST", "/api/youtube/active", { id: e.target.value }); pc = null; pcIn = {}; upTitle = ""; setup = false; render(); load({ quiet: true }); } catch (err) { toast(err.message, "bad"); load(); }
}
// Đổi kênh ở thanh bên: server đã đổi kênh đang chọn, chỉ cần tải lại trang.
window.addEventListener("accchange", (e) => { if (e.detail?.pf !== "youtube" || !$(".tab.active[data-tab='youtube']")) return; pc = null; pcIn = {}; upTitle = ""; setup = false; load(); });
window.__youtube = { onTab(tab) { clearTimeout(poll); if (tab !== "youtube") return; const r = root(); r.onclick = click; r.onsubmit = submit; r.onchange = change; render(); load(); } };
