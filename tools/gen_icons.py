import os, sys
from PIL import Image, ImageDraw

root = sys.argv[1]
os.makedirs(os.path.join(root, "icons"), exist_ok=True)

def icon(size):
    s = size * 8  # supersample
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = s // 5
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=(26, 115, 232, 255))
    w = s // 14
    # headphones band
    d.arc([s * 0.2, s * 0.18, s * 0.8, s * 0.78], start=180, end=360, fill="white", width=w)
    # ear cups
    d.rounded_rectangle([s * 0.16, s * 0.48, s * 0.32, s * 0.78], radius=s // 20, fill="white")
    d.rounded_rectangle([s * 0.68, s * 0.48, s * 0.84, s * 0.78], radius=s // 20, fill="white")
    # play triangle
    d.polygon([(s * 0.43, s * 0.45), (s * 0.43, s * 0.75), (s * 0.62, s * 0.60)], fill=(251, 188, 4, 255))
    return img.resize((size, size), Image.LANCZOS)

for size in (16, 48, 128):
    icon(size).save(os.path.join(root, "icons", f"icon{size}.png"))
print("ok")
