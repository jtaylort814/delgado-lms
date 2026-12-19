"""Generate square favicons: the Delgado Logistics shield logo centered on the navigation navy (#112740).

Run after replacing assets/Delgado-logo.png:  python3 scripts/generate-favicon.py
Outputs assets/favicon-16.png, favicon-32.png, favicon-48.png and a multi-size assets/favicon.ico.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
LOGO = ROOT / "assets" / "Delgado-logo.png"
NAVY = (0x11, 0x27, 0x40, 255)  # --navy, the navigation menu background
SIZES = (16, 32, 48)
LOGO_FILL = 0.84  # fraction of the square the shield may occupy (keeps a little breathing room)
MASTER = 512


def compose(size):
    logo = Image.open(LOGO).convert("RGBA")
    logo = logo.crop(logo.getchannel("A").getbbox())  # trim transparent margins only
    scale = (MASTER * LOGO_FILL) / max(logo.size)  # uniform scale: proportions preserved, no cropping
    scaled = logo.resize((max(1, round(logo.width * scale)), max(1, round(logo.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGBA", (MASTER, MASTER), NAVY)
    canvas.alpha_composite(scaled, ((MASTER - scaled.width) // 2, (MASTER - scaled.height) // 2))
    return canvas.resize((size, size), Image.LANCZOS)


icons = {size: compose(size) for size in SIZES}
for size, image in icons.items():
    image.save(ROOT / "assets" / f"favicon-{size}.png", optimize=True)
icons[48].save(ROOT / "assets" / "favicon.ico", sizes=[(s, s) for s in SIZES], append_images=[icons[16], icons[32]])
print("favicons written:", ", ".join(f"favicon-{s}.png" for s in SIZES), "favicon.ico")
