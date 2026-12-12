#!/bin/bash
# SocialAI Lite — nhấn đúp để chạy trên macOS / Double-click to run on macOS.
# Lần đầu: cài thư viện (vài phút). Các lần sau: mở app ngay.
# Đóng cửa sổ này (hoặc Ctrl+C) là tắt app / Close this window to stop the app.

cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

pause_exit() { echo; read -r -p "Nhấn Enter để đóng / Press Enter to close… " _; exit "${1:-1}"; }

echo "=== SocialAI Lite ==="

# 1. Node.js 22+
if ! command -v node >/dev/null 2>&1; then
  echo "Chưa có Node.js. Hãy cài bản LTS ở trang vừa mở, rồi nhấn đúp file này lần nữa."
  echo "Node.js is not installed. Install the LTS version from the page that just opened, then run this file again."
  open "https://nodejs.org/"
  pause_exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node.js $(node -v) quá cũ, cần bản 22 trở lên. Cài bản LTS ở trang vừa mở."
  echo "Node.js $(node -v) is too old; version 22 or later is required."
  open "https://nodejs.org/"
  pause_exit 1
fi

# 2. File cấu hình
[ -f .env ] || cp .env.example .env

PORT="$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
PORT="${PORT:-8789}"
URL="http://127.0.0.1:$PORT"

# 3. Đã chạy rồi thì chỉ mở trình duyệt
if curl -s --max-time 2 "$URL/api/health" | grep -q '"app":"SocialAI"'; then
  echo "SocialAI đang chạy sẵn → mở $URL"
  open "$URL"
  exit 0
fi

# 4. Thư viện (chỉ lần đầu hoặc sau khi cập nhật)
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then
  echo "Đang cài thư viện, lần đầu mất vài phút… / Installing dependencies, this takes a few minutes the first time…"
  npm ci --no-audit --no-fund || { echo "Cài thư viện lỗi / Install failed."; pause_exit 1; }
  touch node_modules
fi

# 5. Mở trình duyệt khi app sẵn sàng
(
  for _ in $(seq 1 60); do
    if curl -s --max-time 1 "$URL/api/health" >/dev/null 2>&1; then open "$URL"; exit 0; fi
    sleep 1
  done
) &

echo "Đang chạy ở $URL — giữ cửa sổ này mở. Đóng cửa sổ là tắt app."
echo "Running at $URL — keep this window open. Closing it stops the app."
node --env-file-if-exists=.env server.js
pause_exit $?
