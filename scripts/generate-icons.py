"""Generate the AntiReel icons (original artwork: a portrait film strip under a "no" sign in
Instagram's colour gradient).

Outputs
  chrome-extension/icons/icon{16,32,48,128}.png  rounded square, transparent corners
  mobile-app/assets/icon.png                        1024x1024, full-bleed, no alpha (iOS masks it)
  mobile-app/assets/splash-icon.png                 1024x1024 symbol on transparent background
  mobile-app/assets/adaptive-icon.png               Android adaptive icon foreground: symbol inside the
                                                    safe zone, transparent (background color in app.json)
  mobile-app/assets/adaptive-icon-monochrome.png    Android 13+ themed icon: one-color silhouette

Usage (from the repository root):  python scripts/generate-icons.py
Requires Pillow (pip install pillow). The generated PNGs are committed, so this only needs to run
if you change the artwork.
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SUPERSAMPLE = 4
BASE = 1024

BG_TOP = (36, 36, 44)
BG_BOTTOM = (16, 16, 20)
FRAME = (245, 245, 247)
PLAY = (30, 30, 36)

# The "no" sign is painted in Instagram's colour gradient (yellow, orange, pink, purple, blue),
# radiating from the bottom-left of the ring as on Instagram's own icon. Positions run from the
# gradient's centre (0) to the point of the ring farthest from it (1), so all five colours show on
# the ring.
RING_GRADIENT = [
    (0.00, (254, 218, 117)),  # #FEDA75 yellow
    (0.10, (254, 218, 117)),
    (0.32, (250, 126, 30)),   # #FA7E1E orange
    (0.52, (214, 41, 118)),   # #D62976 pink
    (0.72, (150, 47, 191)),   # #962FBF purple
    (0.95, (79, 91, 213)),    # #4F5BD5 blue
    (1.00, (79, 91, 213)),
]
GRADIENT_CENTRE = (0.30, 1.07)  # within the ring's square: 30% from the left, just below the bottom


def background(size: int) -> Image.Image:
    """Vertical gradient, RGB."""
    img = Image.new("RGB", (size, size), BG_BOTTOM)
    draw = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(BG_TOP, BG_BOTTOM))
        draw.line([(0, y), (size, y)], fill=color)
    return img


def sprocket_holes(size: int):
    """Rectangles of the film-strip perforations along both long edges of the portrait frame."""
    s = size / BASE
    fw, fh = 330 * s, 520 * s
    fx0, fy0 = (size - fw) / 2, (size - fh) / 2
    hw, hh, step = 34 * s, 40 * s, 80 * s
    holes = []
    y = fy0 + 44 * s
    while y + hh <= fy0 + fh - 40 * s:
        for x in (fx0 + 26 * s, fx0 + fw - 26 * s - hw):
            holes.append([x, y, x + hw, y + hh])
        y += step
    return holes


def gradient_colour(t: float):
    """Colour of RING_GRADIENT at position t (0..1)."""
    for (t0, c0), (t1, c1) in zip(RING_GRADIENT, RING_GRADIENT[1:]):
        if t <= t1:
            f = 0 if t1 == t0 else (t - t0) / (t1 - t0)
            return tuple(round(a + (b - a) * f) for a, b in zip(c0, c1))
    return RING_GRADIENT[-1][1]


def ring_gradient(box: int) -> Image.Image:
    """RING_GRADIENT over a square of the ring's size, RGB. Computed small and scaled up (the
    gradient is smooth, so nothing is lost)."""
    n = 256
    gx, gy = GRADIENT_CENTRE
    reach = ((0.5 - gx) ** 2 + (0.5 - gy) ** 2) ** 0.5 + 0.5  # through the ring's centre to its far edge
    small = Image.new("RGB", (n, n))
    small.putdata([
        gradient_colour(min(1.0, (((x + 0.5) / n - gx) ** 2 + ((y + 0.5) / n - gy) ** 2) ** 0.5 / reach))
        for y in range(n) for x in range(n)
    ])
    return small.resize((box, box), Image.BICUBIC)


def symbol(size: int) -> Image.Image:
    """Portrait film strip with a play mark, crossed by a prohibition sign. RGBA."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = size / BASE

    # Portrait "reel" frame with perforations.
    fw, fh = 330 * s, 520 * s
    fx0, fy0 = (size - fw) / 2, (size - fh) / 2
    draw.rounded_rectangle([fx0, fy0, fx0 + fw, fy0 + fh], radius=48 * s, fill=FRAME)
    for hole in sprocket_holes(size):
        draw.rounded_rectangle(hole, radius=8 * s, fill=PLAY)

    # Play mark inside the frame.
    cx, cy, r = size / 2 + 10 * s, size / 2, 72 * s
    draw.polygon([(cx - r * 0.8, cy - r), (cx - r * 0.8, cy + r), (cx + r, cy)], fill=PLAY)

    # Prohibition ring + slash: drawn as a mask, filled with the gradient.
    ring_r, width = 400 * s, 64 * s
    c = size / 2
    mask = Image.new("L", (size, size), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.ellipse([c - ring_r, c - ring_r, c + ring_r, c + ring_r], outline=255, width=round(width))
    off = (ring_r - width / 2) * 0.7071
    mask_draw.line([(c - off, c - off), (c + off, c + off)], fill=255, width=round(width))
    paint = Image.new("RGB", (size, size))
    paint.paste(ring_gradient(round(2 * ring_r)), (round(c - ring_r), round(c - ring_r)))
    paint.putalpha(mask)
    img.alpha_composite(paint)
    return img


# Android adaptive icons: 108 dp canvas, launchers may crop to a 66 dp circle. The symbol (ring
# diameter ~84% of its canvas) is scaled so the whole ring stays inside that circle with a margin.
ADAPTIVE_SCALE = 0.66


def symbol_monochrome(size: int) -> Image.Image:
    """Same symbol as one-color silhouette (white + alpha); the system tints it. Perforations, play
    mark and a gap around the slash are cut out so the shapes stay readable in a single color."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = size / BASE
    white, clear = (255, 255, 255, 255), (0, 0, 0, 0)

    fw, fh = 330 * s, 520 * s
    fx0, fy0 = (size - fw) / 2, (size - fh) / 2
    draw.rounded_rectangle([fx0, fy0, fx0 + fw, fy0 + fh], radius=48 * s, fill=white)
    for hole in sprocket_holes(size):
        draw.rounded_rectangle(hole, radius=8 * s, fill=clear)

    cx, cy, r = size / 2 + 10 * s, size / 2, 72 * s
    draw.polygon([(cx - r * 0.8, cy - r), (cx - r * 0.8, cy + r), (cx + r, cy)], fill=clear)

    ring_r, width = 400 * s, 64 * s
    c = size / 2
    draw.ellipse([c - ring_r, c - ring_r, c + ring_r, c + ring_r], outline=white, width=round(width))
    off = (ring_r - width / 2) * 0.7071
    draw.line([(c - off, c - off), (c + off, c + off)], fill=clear, width=round(width + 40 * s))
    draw.line([(c - off, c - off), (c + off, c + off)], fill=white, width=round(width))
    return img


def adaptive_foreground(size: int, monochrome: bool = False) -> Image.Image:
    """Symbol scaled into the adaptive-icon safe zone, centered on a transparent canvas."""
    big = size * SUPERSAMPLE
    inner = round(big * ADAPTIVE_SCALE)
    sym = (symbol_monochrome(big) if monochrome else symbol(big)).resize((inner, inner), Image.LANCZOS)
    canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    offset = (big - inner) // 2
    canvas.alpha_composite(sym, (offset, offset))
    return canvas.resize((size, size), Image.LANCZOS)


def render(size: int, rounded: bool, with_background: bool = True) -> Image.Image:
    big = size * SUPERSAMPLE
    sym = symbol(big)
    if not with_background:
        return sym.resize((size, size), Image.LANCZOS)
    canvas = background(big).convert("RGBA")
    canvas.alpha_composite(sym)
    if rounded:
        mask = Image.new("L", (big, big), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, big - 1, big - 1], radius=round(big * 0.22), fill=255)
        canvas.putalpha(mask)
        return canvas.resize((size, size), Image.LANCZOS)
    return canvas.convert("RGB").resize((size, size), Image.LANCZOS)


def main() -> None:
    ext_dir = ROOT / "chrome-extension" / "icons"
    app_dir = ROOT / "mobile-app" / "assets"
    ext_dir.mkdir(parents=True, exist_ok=True)
    app_dir.mkdir(parents=True, exist_ok=True)

    for size in (16, 32, 48, 128):
        render(size, rounded=True).save(ext_dir / f"icon{size}.png", optimize=True)
    render(1024, rounded=False).save(app_dir / "icon.png", optimize=True)
    render(1024, rounded=False, with_background=False).save(app_dir / "splash-icon.png", optimize=True)
    adaptive_foreground(1024).save(app_dir / "adaptive-icon.png", optimize=True)
    adaptive_foreground(1024, monochrome=True).save(app_dir / "adaptive-icon-monochrome.png", optimize=True)
    print("icons written to", ext_dir, "and", app_dir)


if __name__ == "__main__":
    main()
