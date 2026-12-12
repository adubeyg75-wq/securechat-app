"""Generate SecureChat PNG icons (run once; requires Pillow)."""
import math
from PIL import Image, ImageDraw

C0 = (0x6D, 0x5E, 0xFC)
C1 = (0x9A, 0x5C, 0xFF)
C2 = (0x22, 0xD3, 0xEE)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    denom = 2 * size - 2
    for y in range(size):
        for x in range(size):
            t = (x + y) / denom
            px[x, y] = lerp(C0, C1, t / 0.55) if t < 0.55 else lerp(C1, C2, (t - 0.55) / 0.45)
    return img


def shield_points(size, scale=1.0, cx=0.5, cy=0.5):
    pts = [(0.50, 0.16), (0.79, 0.27), (0.79, 0.53), (0.50, 0.84), (0.21, 0.53), (0.21, 0.27)]
    out = []
    for x, y in pts:
        x = cx + (x - 0.5) * scale
        y = cy + (y - 0.5) * scale
        out.append((x * size, y * size))
    return out


def check_points(size, scale=1.0, cx=0.5, cy=0.5):
    pts = [(0.39, 0.50), (0.47, 0.59), (0.63, 0.40)]
    out = []
    for x, y in pts:
        x = cx + (x - 0.5) * scale
        y = cy + (y - 0.5) * scale
        out.append((x * size, y * size))
    return out


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def draw_glyph(draw, size, scale=1.0, width=None):
    w = width or max(2, int(size * 0.055 * scale))
    draw.line(shield_points(size, scale), fill="white", width=w, joint="curve")
    draw.line(check_points(size, scale), fill="white", width=w, joint="curve")


def make_icon(size, maskable=False):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    grad = gradient(size).convert("RGBA")
    if maskable:
        img.paste(grad, (0, 0))
        draw = ImageDraw.Draw(img)
        draw_glyph(draw, size, scale=0.72)
    else:
        mask = rounded_mask(size, int(size * 0.23))
        img.paste(grad, (0, 0), mask)
        draw = ImageDraw.Draw(img)
        draw_glyph(draw, size, scale=0.82)
    return img


def make_badge(size):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    w = max(2, int(size * 0.09))
    draw.line(shield_points(size, 0.9), fill="white", width=w, joint="curve")
    draw.line(check_points(size, 0.9), fill="white", width=w, joint="curve")
    return img


if __name__ == "__main__":
    import os

    here = os.path.join(os.path.dirname(__file__), "..", "static", "icons")
    here = os.path.abspath(here)
    make_icon(192).save(os.path.join(here, "icon-192.png"))
    make_icon(512).save(os.path.join(here, "icon-512.png"))
    make_icon(512, maskable=True).save(os.path.join(here, "icon-maskable-512.png"))
    make_badge(72).save(os.path.join(here, "badge.png"))
    print("icons written to", here)
