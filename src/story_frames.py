"""Vẽ khung hình cho video truyện (nền tối + tiêu đề + phụ đề tiếng Việt) bằng Pillow.

ffmpeg trên máy không có drawtext/libass nên chữ được vẽ ở đây: mỗi câu phụ đề là một ảnh PNG
đủ khung; Node ghép các ảnh theo thời lượng lời đọc rồi phủ hiệu ứng (nhiễu, chớp, viền tối).

Đầu vào (stdin, JSON): {"w","h","title","sub","chunks":[str],"out":thư mục,"seed":int}
Đầu ra: out/f00000.png… và in ra số ảnh đã vẽ.
"""
import json
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONTS = [
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
]
BOLD = ["/System/Library/Fonts/Supplemental/Arial Bold.ttf"] + FONTS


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


def background(w, h, seed):
    """Nền u ám: chuyển màu xanh đen + vài vệt sương mờ, không lấy hình của ai."""
    rnd = random.Random(seed)
    img = Image.new("RGB", (w, h))
    px = img.load()
    top, bot = (8, 10, 16), (24, 14, 18) if seed % 2 else (10, 22, 24)
    for y in range(h):
        k = y / h
        c = tuple(int(top[i] + (bot[i] - top[i]) * k) for i in range(3))
        for x in range(w):
            px[x, y] = c
    fog = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(fog)
    for _ in range(14):
        cx, cy = rnd.randint(-w // 4, w + w // 4), rnd.randint(h // 4, h)
        r = rnd.randint(w // 6, w // 2)
        d.ellipse((cx - r, cy - r // 3, cx + r, cy + r // 3), fill=rnd.randint(18, 40))
    fog = fog.filter(ImageFilter.GaussianBlur(w // 18))
    img.paste((120, 130, 140), (0, 0), fog)
    # Bóng cây/cửa sổ mờ phía xa cho có chiều sâu.
    sil = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(sil)
    base = int(h * 0.78)
    x = 0
    while x < w:
        bw = rnd.randint(w // 20, w // 8)
        bh = rnd.randint(h // 12, h // 4)
        d.rectangle((x, base - bh, x + bw, h), fill=255)
        if rnd.random() < 0.5:
            wx = x + bw // 3
            d.rectangle((wx, base - bh + bh // 4, wx + max(4, bw // 5), base - bh + bh // 4 + max(6, bh // 8)), fill=0)
        x += bw + rnd.randint(0, w // 30)
    sil = sil.filter(ImageFilter.GaussianBlur(3))
    img.paste((3, 3, 5), (0, 0), sil)
    return img


def main():
    a = json.load(sys.stdin)
    w, h, out = int(a["w"]), int(a["h"]), a["out"]
    vertical = h > w
    os.makedirs(out, exist_ok=True)
    bg = background(w, h, int(a.get("seed", 1)))
    d = ImageDraw.Draw(bg)
    tf = font(BOLD, int(w * (0.052 if vertical else 0.03)))
    sf = font(FONTS, int(w * (0.03 if vertical else 0.018)))
    y = int(h * (0.08 if vertical else 0.06))
    for line in wrap(d, a.get("title", ""), tf, w * 0.86):
        d.text((w / 2, y), line, font=tf, fill=(196, 40, 40), anchor="ma", stroke_width=2, stroke_fill=(0, 0, 0))
        y += int(tf.size * 1.25)
    if a.get("sub"):
        d.text((w / 2, y + 6), a["sub"], font=sf, fill=(170, 170, 178), anchor="ma")

    cf = font(BOLD, int(w * (0.062 if vertical else 0.04)))
    box_w = w * (0.84 if vertical else 0.8)
    cy = h * (0.55 if vertical else 0.72)
    n = 0
    for text in a["chunks"]:
        img = bg.copy()
        dd = ImageDraw.Draw(img)
        lines = wrap(dd, text, cf, box_w)
        lh = int(cf.size * 1.3)
        y0 = cy - lh * len(lines) / 2
        for i, line in enumerate(lines):
            dd.text((w / 2, y0 + i * lh), line, font=cf, fill=(240, 236, 228), anchor="ma", stroke_width=max(2, cf.size // 14), stroke_fill=(0, 0, 0))
        img.save(os.path.join(out, "f%05d.png" % n), optimize=False, compress_level=1)
        n += 1
    print(n)


if __name__ == "__main__":
    main()
