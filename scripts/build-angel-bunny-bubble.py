# 用参考图生成弹幕姬「沐沐的专属气泡」：public/danmaku/bubbles/angel-bunny.png（长款）和 angel-bunny-short.png（短款）
# 参考图：docs/danmaku-bubbles/angel-bunny-long-reference.webp / angel-bunny-short-reference.webp（小萝卜给的，透明底）。
# 两张都是对称的名牌框，正中上方有兔耳朵、光环和大蝴蝶结，中间没法拉长，所以整张原样显示（fixed），
# 字少用短款、字多用长款，两款一样高；字放不下时弹幕姬自己缩小字号、换行。
# 原图颜色偏灰偏黄（粉色发闷、白色发米黄），这里平滑地调成干净的樱花粉和奶白：
#   粉色一带去灰、略提饱和度；发黄发灰的浅色去黄去灰；中间调略提亮；金色（光环、十字架、珍珠）和蓝眼睛不动。
#   全部是连续变化的权重，不会出现色块。几乎不透明（≥235）的补成完全不透明（原图有一点点透明，直播背景会透出来）。
# 改了图要换文件名（PNG 缓存一天），并在 lib/danmaku.cjs 的 RETIRED_IMAGES 里登记旧名字。
# 需要 Pillow + numpy：python scripts/build-angel-bunny-bubble.py
from pathlib import Path
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent.parent
HEIGHT = 400   # 两款都缩成一样高


def rgb_to_hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx, mn = rgb.max(-1), rgb.min(-1); d = mx - mn
    h = np.zeros_like(mx)
    m = d > 1e-6
    rr = m & (mx == r); gg = m & (mx == g) & ~rr; bb = m & ~rr & ~gg
    h[rr] = ((g - b)[rr] / d[rr]) % 6; h[gg] = (b - r)[gg] / d[gg] + 2; h[bb] = (r - g)[bb] / d[bb] + 4
    s = np.where(mx > 1e-6, d / np.maximum(mx, 1e-6), 0)
    return np.stack([h / 6, s, mx], -1)


def hsv_to_rgb(hsv):
    h, s, v = hsv[..., 0] * 6, hsv[..., 1], hsv[..., 2]
    i = np.floor(h).astype(int) % 6; f = h - np.floor(h)
    p, q, t = v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))
    out = np.zeros(hsv.shape)
    for k, (a, b, c) in enumerate([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)]):
        sel = i == k
        out[..., 0][sel], out[..., 1][sel], out[..., 2][sel] = a[sel], b[sel], c[sel]
    return out


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def tone(path):
    px = np.asarray(Image.open(path).convert('RGBA')).astype(np.float64)
    alpha = np.where(px[..., 3] >= 235, 255, px[..., 3])
    rgb = px[..., :3] / 255
    hsv = rgb_to_hsv(rgb)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    hue = np.where(h > 0.5, h - 1, h)                          # 粉色一带在 -0.14～0.07
    # 粉色程度：色相离樱花粉（-0.03）越近、越不灰，越算粉
    w_pink = np.clip(1 - np.abs(hue + 0.03) / 0.12, 0, 1) * smooth(s, 0.03, 0.12)
    hue = hue + (-0.03 - hue) * 0.35 * w_pink
    s = s * (1 + 0.32 * w_pink)
    # 发黄发灰的浅色（框里面、羽毛、蕾丝）：去黄、去灰
    w_pale = smooth(v, 0.72, 0.9) * (1 - smooth(s, 0.1, 0.22))
    warm = np.clip(1 - np.abs(hue - 0.08) / 0.08, 0, 1)
    hue = hue + (-0.03 - hue) * w_pale * warm
    s = s * (1 - 0.35 * w_pale)
    # 中间调提亮一点，暗的描边不动
    v = v + (v ** 0.9 - v) * smooth(v, 0.45, 0.75)
    h = np.where(hue < 0, hue + 1, hue)
    out = hsv_to_rgb(np.stack([h, s, v], -1))
    gold = (hsv[..., 0] > 0.06) & (hsv[..., 0] < 0.16) & (hsv[..., 1] > 0.16)
    out[gold] = np.clip(rgb[gold] * 1.05, 0, 1)
    blue = (hsv[..., 0] > 0.5) & (hsv[..., 0] < 0.7) & (hsv[..., 1] > 0.15)
    out[blue] = rgb[blue]
    img = Image.fromarray(np.dstack([out * 255, alpha]).round().clip(0, 255).astype(np.uint8), 'RGBA')
    img = img.crop(Image.fromarray(((alpha > 8) * 255).astype(np.uint8)).getbbox())
    return img.resize((round(img.width * HEIGHT / img.height), HEIGHT), Image.LANCZOS)


for kind, name in (('long', 'angel-bunny'), ('short', 'angel-bunny-short')):
    img = tone(root / 'docs' / 'danmaku-bubbles' / f'angel-bunny-{kind}-reference.webp')
    img.save(root / 'public' / 'danmaku' / 'bubbles' / f'{name}.png', optimize=True)
    print(f'{name}.png {img.width}x{img.height} ratio {img.width}/{img.height}')
# 文字区（占图片宽高的百分比）：左边让开兔子和翅膀，右边让开十字架挂饰，上面让开正中蝴蝶结的飘带，下面让开小翅膀和蝴蝶结。
# 长短两款上下留白加起来一样（44 + 32），所以两款气泡一样高。
print('long  box: left 23.5 right 22.5 top 44 bottom 32')
print('short box: left 31 right 25 top 44 bottom 32')
