/* YouTube Studio: nhận video từ SocialAI (qua background), gắn vào hộp tải lên và điền sẵn
   tiêu đề, mô tả, mục "dành cho trẻ em". KHÔNG bấm Tiếp/Đăng: người dùng tự chọn chế độ
   hiển thị và bấm ở bước cuối. Chỉ được background tiêm vào khi có việc đăng video. */
(() => {
  if (window.__saiYtStudio) return;
  window.__saiYtStudio = true;
  const parts = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Studio dùng web component: tìm xuyên qua cả shadow root.
  function deepAll(sel, root = document, out = []) {
    out.push(...root.querySelectorAll(sel));
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) deepAll(sel, el.shadowRoot, out);
    return out;
  }
  const q = (...sels) => { for (const s of sels) { const el = deepAll(s)[0]; if (el) return el; } return null; };
  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(400); }
    return null;
  }
  function bytes(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function setText(box, text) {
    box.focus();
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
    if (box.innerText.trim() !== text.trim()) {
      box.textContent = text;
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    return box.innerText.trim() === text.trim();
  }

  async function fill(m) {
    const blob = new Blob(parts[m.key] || [], { type: m.mime || "video/mp4" });
    delete parts[m.key];
    if (!blob.size) throw new Error("chưa nhận được video từ SocialAI");
    const picker = () => q("ytcp-uploads-file-picker input[type=file]", "input[type=file][name=Filedata]", "ytcp-uploads-dialog input[type=file]");
    let input = await waitFor(picker, 20000);
    if (!input) {
      // Hộp tải lên chưa tự mở: bấm nút Tải video lên của trang Nội dung.
      q("#upload-icon", "ytcp-icon-button#upload-icon")?.click();
      input = await waitFor(picker, 15000);
    }
    if (!input) throw new Error("không mở được hộp tải lên của YouTube Studio — thử mở studio.youtube.com và tải lại trang");
    const dt = new DataTransfer();
    dt.items.add(new File([blob], m.name || "video.mp4", { type: blob.type }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    const title = await waitFor(() => q("ytcp-social-suggestions-textbox#title-textarea #textbox", "#title-textarea #textbox"), 120000);
    if (!title) throw new Error("Studio chưa hiện phần Chi tiết sau khi gắn video — kiểm tra tab Studio");
    await sleep(1500); // Studio tự điền tên tệp vào tiêu đề ngay sau khi nhận video; chờ rồi mới ghi đè.
    const warn = [];
    if (!setText(title, m.title || "")) warn.push("tiêu đề chưa điền được, hãy gõ tay");
    if (m.description) {
      const desc = q("ytcp-social-suggestions-textbox#description-textarea #textbox", "#description-textarea #textbox");
      if (!desc || !setText(desc, m.description)) warn.push("mô tả chưa điền được, hãy dán tay");
    }
    const kids = q(`tp-yt-paper-radio-button[name="${m.madeForKids ? "VIDEO_MADE_FOR_KIDS_MFK" : "VIDEO_MADE_FOR_KIDS_NOT_MFK"}"]`);
    if (kids) kids.click(); else warn.push('chưa chọn được mục "dành cho trẻ em", hãy chọn tay');
    if (m.synthetic) warn.push('bấm "Hiện thêm" và chọn Có ở mục "Nội dung đã qua chỉnh sửa" (cảnh AI trông như thật)');
    const link = await waitFor(() => {
      const a = q(".video-url-fadeable a", "ytcp-video-info a");
      return a && /youtu\.?be/.test(a.href) ? a : null;
    }, 30000);
    return { ok: true, filled: true, url: link?.href || "", warn: warn.join("; ") };
  }

  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m?.type === "YT_CHUNK") { (parts[m.key] ||= [])[m.i] = bytes(m.data); reply({ ok: true }); return; }
    if (m?.type === "YT_FILL") { fill(m).then(reply, (e) => reply({ ok: false, error: e.message })); return true; }
  });
})();
