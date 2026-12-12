"""Đóng gói SocialAI Lite thành một file zip cho người không dùng git.

Chỉ lấy file git đang theo dõi (không bao giờ có .env, data/ hay node_modules),
thêm tiện ích Chrome đã đóng gói (dist/socialai-extension.zip) để nút "Tải tiện ích"
trong app chạy được ngay. Giữ quyền chạy của file .command trên macOS.

Chạy: npm run pack:release  →  dist/SocialAI-Lite-v<version>.zip
"""
import json
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
version = json.loads((root / "package.json").read_text())["version"]
top = "SocialAI-Lite"
out = root / "dist" / f"SocialAI-Lite-v{version}.zip"
ext = root / "dist" / "socialai-extension.zip"

# Không đưa vào gói: cấu hình riêng của người phát triển và CI.
SKIP_PREFIX = (".claude/", ".github/")
SECRET = (".env", "data/")

if not ext.exists():
    sys.exit("Thiếu dist/socialai-extension.zip. Chạy: npm run pack:extension")

files = subprocess.run(["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True).stdout.decode().split("\0")
files = [f for f in files if f and not f.startswith(SKIP_PREFIX) and not (f.startswith("dist/") and f.endswith(".zip") and f != "dist/socialai-extension.zip")]
for f in files:
    if f == SECRET[0] or f.startswith(SECRET[1]):
        sys.exit(f"Dừng: {f} chứa dữ liệu riêng, không được đóng gói")


def add(z, src: Path, name: str):
    info = zipfile.ZipInfo.from_file(src, name)
    mode = src.stat().st_mode
    exe = name.endswith((".command", ".sh")) or mode & stat.S_IXUSR
    info.external_attr = ((0o100755 if exe else 0o100644) & 0xFFFF) << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    z.writestr(info, src.read_bytes())


out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(files):
        p = root / f
        if p.is_file():
            add(z, p, f"{top}/{f}")
    if "dist/socialai-extension.zip" not in files:
        add(z, ext, f"{top}/dist/socialai-extension.zip")

print(f"{out} ({out.stat().st_size // 1024} KB)")
