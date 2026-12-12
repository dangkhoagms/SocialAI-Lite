"""Vẽ lớp chữ (PNG trong suốt 1080x1920) cho từng cảnh của video hook để ffmpeg phủ lên clip nền.

ffmpeg trên máy không có drawtext nên chữ vẽ bằng Pillow, giống src/story_frames.py.

Đầu vào (stdin, JSON): {"w","h","brand","out_dir","slides":[{"text","kind"}]}
  - kind "hook": chữ to ở 1/3 trên (câu mở, gây tò mò)
  - kind "point": một ý (vd "1. Chia lương làm 3 hũ"), chữ vừa, giữa khung, có nhãn "số/tổng" nhỏ phía trên
  - kind "outro": câu kết mời bình luận, chữ to, giữa khung
  - brand: tên Page nhỏ ở cuối khung (để trống thì bỏ)
Đầu ra: out_dir/ov0.png, ov1.png… theo thứ tự slides; in ra số ảnh.
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

BOLD = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
]
REG = ["/System/Library/Fonts/Supplemental/Arial.ttf"] + BOLD
NBSP = " "

# kind → (tâm theo chiều dọc, cỡ chữ tối đa theo bề ngang, độ mờ nền)
STYLE = {"hook": (0.26, 0.085, 150), "point": (0.42, 0.072, 165), "outro": (0.42, 0.08, 165)}


def font(paths, size):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def glue_numbers(text):
    """Giữ số đi liền chữ sau nó ("9 triệu", "40 triệu/năm", "Ngày 12:") để không bị ngắt dòng giữa chừng."""
    words, out = text.split(), []
    i = 0
    while i < len(words):
        w = words[i]
        if any(c.isdigit() for c in w) and w[-1] not in ",.!?:;" and i + 1 < len(words):
            out.append(w + NBSP + words[i + 1])
            i += 2
        else:
            out.append(w)
            i += 1
    return out


def wrap(draw, text, fnt, width):
    lines, cur = [], ""
    for word in glue_numbers(text):
        t = (cur + " " + word).strip()
        if draw.textlength(t, font=fnt) <= width or not cur:
            cur = t
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def draw_slide(w, h, text, kind, brand, tag):
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cy, rel, alpha = STYLE.get(kind, STYLE["hook"])
    text = " ".join(str(text).split())
    # Chữ to vừa khung: câu dài thì thu cỡ chữ để không quá 5 dòng.
    size = int(w * rel)
    while True:
        f = font(BOLD, size)
        lines = wrap(d, text, f, w * 0.82)
        if len(lines) <= 5 or size <= int(w * 0.05):
            break
        size -= 4
    lh = int(f.size * 1.22)
    pad = int(w * 0.045)
    tf = font(BOLD, int(w * 0.04)) if tag else None
    tag_h = int(tf.size * 1.6) if tag else 0
    box_h = lh * len(lines) + pad * 2 + tag_h
    top = int(h * cy) - box_h // 2
    widest = max((d.textlength(x, font=f) for x in lines), default=0)
    if tag:
        widest = max(widest, d.textlength(tag, font=tf))
    box_w = min(w * 0.94, widest + pad * 2)
    d.rounded_rectangle(((w - box_w) / 2, top, (w + box_w) / 2, top + box_h), radius=int(w * 0.035), fill=(0, 0, 0, alpha))
    if tag:
        d.text((w / 2, top + pad * 0.7), tag, font=tf, fill=(255, 205, 64, 255), anchor="ma")
    for i, line in enumerate(lines):
        d.text((w / 2, top + pad + tag_h + i * lh), line, font=f, fill=(255, 255, 255, 255), anchor="ma",
               stroke_width=max(2, f.size // 16), stroke_fill=(0, 0, 0, 255))
    if brand:
        bf = font(REG, int(w * 0.032))
        d.text((w / 2, h * 0.9), brand, font=bf, fill=(255, 255, 255, 220), anchor="ma",
               stroke_width=2, stroke_fill=(0, 0, 0, 200))
    return img


def main():
    a = json.load(sys.stdin)
    w, h = int(a.get("w", 1080)), int(a.get("h", 1920))
    brand = str(a.get("brand", "")).strip()
    slides = a.get("slides") or [{"text": a.get("hook", ""), "kind": "hook"}]
    total = sum(1 for s in slides if s.get("kind") == "point")
    n = 0
    for i, s in enumerate(slides):
        kind = s.get("kind", "hook")
        tag = ""
        if kind == "point" and total > 1:
            n += 1
            tag = f"{n}/{total}"
        img = draw_slide(w, h, s.get("text", ""), kind, brand, tag)
        img.save(os.path.join(a["out_dir"], f"ov{i}.png"))
    print(len(slides))


if __name__ == "__main__":
    main()
