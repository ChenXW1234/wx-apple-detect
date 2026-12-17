# -*- coding: utf-8 -*-
"""Generate docs/assets/readme-hero.png (project hero banner)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 640
root = Path(r"C:\Users\LENOVO\Desktop\dazuoye")


def font(size, bold=False):
    names = [r"C:\Windows\Fonts\msyhbd.ttc", r"C:\Windows\Fonts\msyh.ttc"] if bold else [r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\msyhbd.ttc"]
    for name in names:
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


def cover(im, w, h):
    scale = max(w / im.width, h / im.height)
    im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    x = (im.width - w) // 2
    y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))


img = Image.new("RGB", (W, H), (246, 244, 236))
d = ImageDraw.Draw(img)

# 右侧照片
photo = cover(Image.open(root / "miniprogram/images/samples/orchard_ripe.jpg").convert("RGB"), 580, 560)
mask = Image.new("L", photo.size, 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, photo.width, photo.height], radius=36, fill=255)
img.paste(photo, (640, 40), mask)
d.rounded_rectangle([640, 40, 1219, 599], radius=36, outline=(255, 255, 255), width=3)

# 左侧信息区
logo = Image.open(root / "miniprogram/images/logo.png").convert("RGBA").resize((96, 96), Image.LANCZOS)
img.paste(logo, (80, 72), logo)
d.text((196, 78), "果识", font=font(56, True), fill=(31, 42, 32))
d.text((200, 148), "GUOSHI · 苹果成熟度决策助手", font=font(19), fill=(110, 122, 111))

d.text((80, 216), "一拍识熟", font=font(52, True), fill=(47, 122, 69))
d.text((80, 284), "知天卖果", font=font(52, True), fill=(201, 79, 69))

d.text((80, 382), "拍照识别每颗苹果的成熟度，", font=font(23), fill=(31, 42, 32))
d.text((80, 418), "结合天气与行情，直接告诉你", font=font(23), fill=(31, 42, 32))
d.text((80, 454), "「什么时候摘、什么时候卖」。", font=font(23), fill=(31, 42, 32))

chips = ["目标检测", "两阶段分级", "7 天天气预警", "批发价走势", "农事智能体"]
cx, cy = 80, 512
for text in chips:
    f = font(19)
    tw = d.textlength(text, font=f)
    w = int(tw) + 36
    if cx + w > 600:
        cx = 80
        cy += 54
    d.rounded_rectangle([cx, cy, cx + w, cy + 44], radius=22, fill=(232, 242, 234))
    d.text((cx + 18, cy + 10), text, font=f, fill=(47, 122, 69))
    cx += w + 14

d.text((80, 584), "微信小程序 · 端侧/云端识别 + 农事决策闭环", font=font(18), fill=(154, 163, 152))
img.save(root / "docs/assets/readme-hero.png", optimize=True)
print("saved", root / "docs/assets/readme-hero.png")
