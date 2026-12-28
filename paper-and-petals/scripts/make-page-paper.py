"""Makes assets/brand/page_paper.jpg, the paper journal pages are drawn on.

Takes the fibres of the app's own parchment (loading_background.png), lays them
over a soft parchment mottling, and tints the result around the page cream so
its average colour stays #F6EEDD.

    python3 scripts/make-page-paper.py      (needs numpy and pillow)
"""
from pathlib import Path

import numpy as np
from PIL import Image

SIZE = 1500  # square, so it covers both the upright and the square page
CREAM = np.array([0xF6, 0xEE, 0xDD], np.float32)
AGED = np.array([-9, -14, -24], np.float32)  # where the parchment darkens
FIBRE = 5.2  # strength of the fibre relief, in 0-255 levels
MOTTLE = 0.13  # strength of the cloudy ageing

brand = Path(__file__).resolve().parent.parent / "assets" / "brand"
rng = np.random.default_rng(7)


def blur(a, r):
    """A wide blur: shrink by averaging, then scale back up (keeps floats)."""
    im = Image.fromarray(a.astype(np.float32))
    small = im.resize((im.width // r, im.height // r), Image.BOX)
    return np.asarray(small.resize(im.size, Image.BICUBIC))


def smooth_noise(cells):
    n = rng.normal(size=(cells, cells)).astype(np.float32)
    return np.asarray(Image.fromarray(n).resize((SIZE, SIZE), Image.BICUBIC))


src = np.asarray(Image.open(brand / "loading_background.png").convert("L"), np.float32)
relief = src - blur(src, 24)
relief /= relief.std()

# Quilt feathered patches together to reach SIZE without a visible seam.
# Dividing by the root of the summed squares keeps the relief even throughout.
h, w = relief.shape
fy = np.clip(np.minimum(np.arange(h), np.arange(h)[::-1]) / 140, 0.002, 1)
fx = np.clip(np.minimum(np.arange(w), np.arange(w)[::-1]) / 140, 0.002, 1)
feather = np.outer(fy, fx).astype(np.float32)
pad = 160
total = SIZE + 2 * pad
acc = np.zeros((total, total), np.float32)
wsq = np.zeros_like(acc)
for iy, y in enumerate((0, (total - h) // 2, total - h)):
    for ix, x in enumerate((0, total - w)):
        patch = relief[::-1, ::-1] if (iy + ix) % 2 else relief
        acc[y:y + h, x:x + w] += patch * feather
        wsq[y:y + h, x:x + w] += feather ** 2
fibres = (acc / np.sqrt(wsq))[pad:-pad, pad:-pad]

cloud = smooth_noise(5) + 0.6 * smooth_noise(11) + 0.35 * smooth_noise(26) + 0.2 * smooth_noise(70)
cloud = (cloud - cloud.mean()) / cloud.std()

page = CREAM + np.clip(fibres, -3.5, 2.2)[..., None] * FIBRE * np.array([0.75, 0.9, 1.05], np.float32)
page += cloud[..., None] * MOTTLE * AGED
page += (CREAM - page.mean(axis=(0, 1), dtype=np.float64)).astype(np.float32)
Image.fromarray(np.clip(page, 0, 255).astype(np.uint8)).save(
    brand / "page_paper.jpg", quality=86, subsampling=0
)
