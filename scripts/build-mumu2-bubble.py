# 用参考图生成弹幕姬「沐沐的专属气泡2」九宫格素材：public/danmaku/bubbles/mumu2.png
# 参考图：docs/danmaku-bubbles/mumu2-reference.webp（小萝卜给的，白底）：左边金发粉蝴蝶结的天使小女孩坐在气泡左端，
# 右上粉蝴蝶结、右下两颗爱心，中间是一条干净的浅粉圆角长条。
# 1. 抠白底：从图边漫水，凡是没碰到描边（最暗的通道 ≥ 200）的都算「外面」，包括贴纸外圈那层淡粉光晕和底下的淡影；
#    （长条里面先用圆角矩形护住，描边上很淡的缝漏不进去）；外面的像素按「离白色多远」变成半透明（白色全透明、淡粉光晕半透明、描边旁边不透明），颜色除回去，
#    放在深色直播画面上是一圈柔和的粉光，不会有白边。气泡里面、人物身上的白色被描边围着，不会被抠掉。
# 2. 中段换成标准列：左端到头顶小抖动线条之后，右端从蝴蝶结之前开始，中间每行取中位数，弹幕变长时 border-image 拉多长都一样，
#    人物和右边装饰不变形。
# 改了图要换文件名（PNG 缓存一天），并在 lib/danmaku.cjs 的 RETIRED_IMAGES 里登记旧名字。
# 需要 Pillow + numpy：python scripts/build-mumu2-bubble.py
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

root = Path(__file__).resolve().parent.parent
src = Image.open(root / 'docs' / 'danmaku-bubbles' / 'mumu2-reference.webp').convert('RGB')
W, H = src.size  # 1448×1086
rgb = np.asarray(src).astype(np.float32)

# 1. 抠白底
low = rgb.min(axis=2)
# 气泡描边有几处很淡的缝，漫水会漏进长条里面：长条里面（描边内侧的圆角矩形，左端藏在小女孩身后）先护住
inner = Image.new('L', (W, H), 0)
ImageDraw.Draw(inner).rounded_rectangle((300, 443, 1326, 712), 94, fill=255)
open_ = ((low >= 200) & (np.asarray(inner) == 0)).astype(np.uint8) * 255
pad = Image.new('L', (W + 2, H + 2), 255)
pad.paste(Image.fromarray(open_), (1, 1))
ImageDraw.floodfill(pad, (0, 0), 128)
outside = np.asarray(pad)[1:-1, 1:-1] == 128
# 离白色多远 → 透明度：差 4 以内全透明，差 44 以上不透明
alpha = np.ones((H, W), np.float32)
dev = 255 - low
alpha[outside] = np.clip((dev[outside] - 4) / 40, 0, 1)
# 贴纸白边：描边外面 4px 以内不透明（小爱心、星星外圈那层白边要留着，不然深色背景会从边上透出来），再往外 4px 慢慢淡掉
ink = Image.fromarray(((low < 200) * 255).astype(np.uint8))
for r, a in ((4, 1), (5, .8), (6, .6), (7, .4), (8, .2)):
    near = np.asarray(ink.filter(ImageFilter.MaxFilter(r * 2 + 1))) > 0
    alpha = np.where(outside & near, np.maximum(alpha, a), alpha)
safe = np.maximum(alpha, 1e-3)[..., None]
fixed = np.clip(255 - (255 - rgb) / safe, 0, 255)
rgb = np.where(outside[..., None], fixed, rgb)
rgb[alpha <= 0] = 0
px = np.dstack([rgb, alpha * 255])

# 2. 中段换成标准列（接口两边 8px 渐变过去）
CUT_L, CUT_R = 600, 1100
col = np.median(px[:, CUT_L:CUT_R], axis=1)
px[:, CUT_L:CUT_R] = col[:, None]
B = 8
for k in range(B):
    t = (k + 0.5) / B
    px[:, CUT_L - B + k] = px[:, CUT_L - B + k] * (1 - t) + col * t
    px[:, CUT_R + B - 1 - k] = px[:, CUT_R + B - 1 - k] * (1 - t) + col * t
img = Image.fromarray(px.round().clip(0, 255).astype(np.uint8), 'RGBA')

x0, y0, x1, y1 = Image.fromarray(((px[..., 3] > 8) * 255).astype(np.uint8)).getbbox()
x0, y0, x1, y1 = max(0, x0 - 4), max(0, y0 - 4), min(W, x1 + 4), min(H, y1 + 4)
x0 -= (CUT_L - x0) % 2; x1 += (x1 - CUT_R) % 2; y1 += (y1 - y0) % 2   # 缩小一半后切线还在整像素上
img = img.crop((x0, y0, x1, y1))
w, h = img.size
img.resize((w // 2, h // 2), Image.LANCZOS).save(root / 'public' / 'danmaku' / 'bubbles' / 'mumu2.png', optimize=True)

# 文字区：长条里面，左边让开小女孩的头发和手，右边到蝴蝶结和爱心之前；竖直方向在长条内描边（443～710）里再留点边。
TL, TR, TT, TB = 470, 1140, 470, 690
print(f'size {w // 2}x{h // 2} ratio {w}/{h}  (crop {x0},{y0}-{x1},{y1})')
print(f'cap: left {(CUT_L - x0) / w * 100:.2f} right {(x1 - CUT_R) / w * 100:.2f}')
print(f'box: left {(TL - x0) / w * 100:.2f} right {(x1 - TR) / w * 100:.2f} top {(TT - y0) / h * 100:.2f} bottom {(y1 - TB) / h * 100:.2f}')
