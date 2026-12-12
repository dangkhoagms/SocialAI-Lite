const $ = (s) => document.querySelector(s);
let ctx = { platform: null, info: null, settings: null };

function toast(msg, bad = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show ${bad ? "bad" : ""}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast"), 3200);
}

async function bg(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
  if (!res) throw new Error("extension không phản hồi");
  if (!res.ok) throw new Error(res.error || "lỗi không xác định");
  return res;
}

/* ------------------------------ boot / render ----------------------------- */

async function refresh() {
  try {
    ctx = await bg("GET_CONTEXT");
  } catch (err) {
    $("#platform-name").textContent = "Không xác định";
    toast(err.message, true);
    return;
  }
  const info = ctx.info;
  $("#platform-name").textContent = info ? `${info.label}` : "Không phải trang hỗ trợ";
  const pill = $("#login-pill");
  if (!info) {
    pill.className = "pill";
    pill.textContent = "—";
    $("#missing").classList.add("hidden");
    $("#btn-sync").disabled = true;
  } else {
    const loggedIn = info.loggedIn;
    pill.className = `pill ${loggedIn ? "ok" : "bad"}`;
    pill.textContent = loggedIn ? `đã đăng nhập · ${info.cookieCount} cookie` : "chưa đăng nhập";
    $("#btn-sync").disabled = !loggedIn;
    const missingEl = $("#missing");
    if (info.missing?.length) {
      missingEl.textContent = `Thiếu cookie bắt buộc: ${info.missing.join(", ")}`;
      missingEl.classList.remove("hidden");
    } else missingEl.classList.add("hidden");
  }

  try {
    const health = await bg("PING_DASHBOARD");
    $("#dot").className = "dot ok";
    $("#server-line").textContent = health.settings.serverUrl.replace(/^https?:\/\//, "");
  } catch {
    $("#dot").className = "dot bad";
    $("#server-line").textContent = "dashboard chưa chạy";
  }
}

/* -------------------------------- syncing -------------------------------- */

$("#btn-sync").onclick = async () => {
  const btn = $("#btn-sync");
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = "Đang đồng bộ…";
  try {
    const res = await bg("SYNC", { platform: ctx.platform, label: $("#label").value.trim() || undefined });
    const r = res.result || {};
    toast(r.updated ? `Đã cập nhật ${r.account?.label}` : `Đã thêm ${r.account?.label}`, false);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
};

$("#btn-sync-all").onclick = async () => {
  try {
    const res = await bg("SYNC_ALL", {});
    const ok = (res.results || []).filter((r) => !r.error).length;
    toast(`Đồng bộ ${ok}/${res.results.length} nền tảng đang đăng nhập`);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  }
};

$("#dot").className = "dot";
refresh();
