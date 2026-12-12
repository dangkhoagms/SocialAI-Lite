"""Vẽ ảnh thiết kế cho bài Fanpage (tiêu đề lớn + dòng phụ + tên Page) bằng Pillow, chạy trên máy.

Đầu vào (stdin, JSON): {"out": file .png, "headline": str, "sub": str, "page": str, "seed": int,
                        "w": 1080, "h": 1350}
Đầu ra: file PNG tại "out".
"""
import json
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFont

FONTS = [
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
]
BOLD = ["/System/Library/Fonts/Supplemental/Arial Bold.ttf"] + FONTS

# (nền trên, nền dưới, màu nhấn) — chọn theo seed để mỗi bài một tông nhưng vẫn gọn gàng.
PALETTES = [
    ((14, 30, 58), (8, 14, 30), (255, 196, 61)),
    ((22, 64, 52), (8, 28, 24), (140, 236, 180)),
    ((70, 24, 48), (24, 8, 20), (255, 140, 170)),
    ((30, 30, 34), (10, 10, 12), (110, 200, 255)),
    ((88, 40, 14), (30, 12, 4), (255, 214, 120)),
]


def font(paths, size):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def wrap(draw, text, fnt, width):
    lines, cur = [], ""
    for word in text.split():
        t = (cur + " " + word).strip()
        if draw.textlength(t, font=fnt) <= width or not cur:
            cur = t
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def fit(draw, text, width, max_h, start, low):
    """Cỡ chữ lớn nhất mà tiêu đề vừa khung."""
    size = start
    while size > low:
        f = font(BOLD, size)
        lines = wrap(draw, text, f, width)
        if len(lines) * size * 1.22 <= max_h:
            return f, lines, size
        size -= 4
    f = font(BOLD, low)
    return f, wrap(draw, text, f, width), low


def main():
    cfg = json.load(sys.stdin)
    w, h = int(cfg.get("w", 1080)), int(cfg.get("h", 1350))
    rnd = random.Random(int(cfg.get("seed", 1)))
    top, bot, accent = PALETTES[rnd.randrange(len(PALETTES))]
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        t = y / (h - 1)
        c = tuple(int(top[i] * (1 - t) + bot[i] * t) for i in range(3))
        for x in range(w):
            px[x, y] = c
    d = ImageDraw.Draw(img, "RGBA")
    # Vài vòng tròn mờ trang trí.
    for _ in range(3):
        r = rnd.randint(w // 4, w // 2)
        cx, cy = rnd.randint(-r // 2, w), rnd.randint(-r // 2, h)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=accent + (18,))
    pad = int(w * 0.09)
    d.rectangle((pad, int(h * 0.16), pad + 110, int(h * 0.16) + 12), fill=accent + (255,))
    headline = " ".join(str(cfg.get("headline", "")).split())[:160]
    sub = " ".join(str(cfg.get("sub", "")).split())[:220]
    f, lines, size = fit(d, headline, w - 2 * pad, h * 0.46, 110, 52)
    y = int(h * 0.16) + 60
    for ln in lines:
        d.text((pad, y), ln, font=f, fill=(255, 255, 255))
        y += int(size * 1.22)
    if sub:
        fs = font(FONTS, 42)
        y += 30
        for ln in wrap(d, sub, fs, w - 2 * pad)[:5]:
            d.text((pad, y), ln, font=fs, fill=(225, 228, 235))
            y += 58
    page = str(cfg.get("page", ""))[:60]
    if page:
        fp = font(BOLD, 36)
        d.rectangle((0, h - 120, w, h), fill=(0, 0, 0, 90))
        d.ellipse((pad, h - 82, pad + 44, h - 38), fill=accent + (255,))
        d.text((pad + 64, h - 82), page, font=fp, fill=(255, 255, 255))
    img.save(cfg["out"], "PNG", optimize=True)
    print(cfg["out"])


if __name__ == "__main__":
    main()
