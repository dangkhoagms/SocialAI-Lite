#!/bin/bash
# Bật / tắt SocialAI Lite chạy nền (macOS, Linux). Xem cách dùng: scripts/app.sh
# Chỉ đụng tới app chạy từ chính thư mục này, không đụng bản SocialAI khác trên máy.
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
DATA="${REVID_DATA_DIR:-$ROOT/data}"
[ -n "$PORT" ] || PORT="$(grep -E '^PORT=' "$ROOT/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
export PORT="${PORT:-8789}"
URL="http://127.0.0.1:$PORT"

song()  { curl -s -m 3 "$URL/api/health" | grep -q '"app":"SocialAI"'; }
mongo() { pgrep -f "mongod --dbpath $DATA/mongo --port"; }
# PID đang giữ cổng, chỉ khi nó chạy từ thư mục này.
pid() {
  local p
  for p in $(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null); do
    [ "$(lsof -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" = "$ROOT" ] && echo "$p"
  done
}
ban() { lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; }

tat() {
  local p; p="$(pid)"
  if [ -n "$p" ]; then
    echo "Đang tắt SocialAI Lite…"
    kill $p # SIGTERM: app ghi xong dữ liệu rồi mới thoát
    for _ in $(seq 1 40); do [ -z "$(pid)" ] && break; sleep 0.5; done
    [ -n "$(pid)" ] && { echo "LỖI: chưa tắt được app"; return 1; }
  elif ban; then
    echo "Cổng $PORT do chương trình khác giữ (không phải bản ở thư mục này), không đụng tới."
  fi
  p="$(mongo)"
  if [ -n "$p" ]; then
    kill $p
    for _ in $(seq 1 60); do [ -z "$(mongo)" ] && break; sleep 0.5; done
    [ -n "$(mongo)" ] && { echo "LỖI: MongoDB chưa tắt xong"; return 1; }
  fi
  echo "ĐÃ TẮT lúc $(date +%T)"
}

bat() {
  if [ -n "$(pid)" ]; then echo "ĐANG BẬT sẵn → $URL"; return 0; fi
  if ban; then echo "LỖI: cổng $PORT đang do chương trình khác dùng. Đổi PORT trong .env rồi thử lại."; return 1; fi
  command -v node >/dev/null || { echo "LỖI: chưa có Node.js 22 trở lên (https://nodejs.org)"; return 1; }
  [ -d "$ROOT/node_modules" ] || { echo "LỖI: chưa cài thư viện. Chạy: npm ci"; return 1; }
  echo "Đang bật SocialAI Lite…"
  mkdir -p "$DATA"
  (cd "$ROOT" && nohup node --env-file-if-exists=.env server.js >>"$DATA/server.log" 2>&1 </dev/null &)
  for _ in $(seq 1 60); do song && { echo "ĐÃ BẬT lúc $(date +%T) → $URL"; return 0; }; sleep 1; done
  echo "LỖI: app chưa trả lời sau 60 giây, xem $DATA/server.log"; return 1
}

# In kết quả lấy bù tin Zalo. $1 = chỉ tính lượt sau thời điểm này (mili giây).
zalo() {
  curl -s -m 10 "$URL/api/inbox?platform=zalo&limit=1" | SINCE="${1:-0}" node -e '
let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
  let a = []; try { a = JSON.parse(s).accounts.filter((x) => x.platform === "zalo"); } catch {}
  const since = Number(process.env.SINCE), gio = (t) => (t ? new Date(t).toLocaleString("vi-VN") : "-");
  let du = a.length > 0;
  for (const x of a) {
    console.log(`Zalo ${x.label}: ${x.live || "chưa kết nối"}${x.error ? " · lỗi: " + x.error : ""}`);
    for (const [k, ten] of [["user", "chat riêng"], ["group", "nhóm"]]) {
      const c = x.catchup?.[k];
      if (!c || Date.parse(c.at) < since) { du = false; continue; }
      console.log(`  Bù ${ten}: nhận ${c.got} tin, thêm mới ${c.added}, ${c.pages} lô, tin cuối ${gio(c.last)}${c.ok ? "" : " (máy chủ không trả lời)"}`);
    }
  }
  process.exit(du ? 0 : 3);
});'
}

trang_thai() {
  if [ -n "$(pid)" ]; then echo "SocialAI Lite: ĐANG BẬT → $URL"; zalo
  elif ban; then echo "SocialAI Lite: ĐANG TẮT (cổng $PORT do chương trình khác dùng)"
  else echo "SocialAI Lite: ĐANG TẮT"; fi
  [ -n "$(mongo)" ] && echo "MongoDB của app: đang bật" || echo "MongoDB của app: đang tắt"
  return 0
}

thu() {
  local phut="${1:-3}" con t0 out
  case "$phut" in ''|*[!0-9]*|0) echo "Số phút phải là số nguyên từ 1 trở lên"; return 1;; esac
  trap 'echo; echo "Dừng sớm, bật lại app…"; trap - INT TERM; bat; exit 130' INT TERM
  tat || { bat; return 1; }
  echo "Nhờ người khác gửi tin Zalo NGAY BÂY GIỜ. App tự bật lại sau $phut phút (Ctrl+C để bật sớm)."
  for ((con = phut * 60; con > 0; con--)); do printf '\r  còn %02d:%02d ' $((con / 60)) $((con % 60)); sleep 1; done; echo
  trap - INT TERM
  t0="$(($(date +%s) * 1000))"
  bat || return 1
  echo "Chờ Zalo nối lại và lấy bù tin (thường 1–2 phút)…"
  for _ in $(seq 1 60); do out="$(zalo "$t0")" && { echo "$out"; return 0; }; sleep 5; done
  echo "$out"; echo "Chưa lấy bù xong sau 5 phút. Xem lại bằng: scripts/app.sh trang-thai"; return 1
}

case "$1" in
  bat) bat;; tat) tat;; khoi-dong-lai) tat && bat;; trang-thai) trang_thai;; thu) thu "$2";;
  *) cat <<H
Dùng: scripts/app.sh <lệnh>
  tat            tắt hẳn app và MongoDB của app
  bat            bật lại
  khoi-dong-lai  tắt rồi bật
  trang-thai     xem đang bật hay tắt, kết quả bù tin Zalo gần nhất
  thu [phút]     tắt N phút (mặc định 3), tự bật lại rồi in kết quả bù tin Zalo
H
  ;;
esac
