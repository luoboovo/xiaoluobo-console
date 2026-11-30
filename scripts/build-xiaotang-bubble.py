# 用参考图生成弹幕姬「小糖专属气泡」九宫格素材：public/danmaku/bubbles/xiaotang.png
# 参考图是黑底：左边骑紫色九尾狐的眼镜少女贴纸、右边紫色圆角长条，右上蝴蝶结、右下绣球花，长条两头各有星星和花瓣。
# 先把和图边相连的黑底抠成透明（贴纸外圈有白边，抠不进人物的黑裙子和黑丝袜），边缘按亮度去掉黑边；
# 再把星星之后、花瓣之前那段长条换成每行取中位数的「标准列」，border-image 拉多长都一模一样，两端原样不变形。
# 改了图要换文件名（PNG 缓存一天），并在 lib/danmaku.cjs 的 RETIRED_IMAGES 里登记旧名字。
# 需要 Pillow + numpy：python scripts/build-xiaotang-bubble.py
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

root = Path(__file__).resolve().parent.parent
src = Image.open(root / 'docs' / 'danmaku-bubbles' / 'xiaotang-reference.webp').convert('RGB')
W, H = src.size  # 2000×718
rgb = np.asarray(src).astype(np.float32)

# 1. 抠黑底：近黑色、并且和图边连着的区域算背景（外面套一圈黑边，一次漫水就能连到所有角落）。
dark = (rgb.max(axis=2) < 48).astype(np.uint8) * 255
pad = Image.new('L', (W + 2, H + 2), 255)
pad.paste(Image.fromarray(dark), (1, 1))
ImageDraw.floodfill(pad, (0, 0), 128)
# 两处被围起来的黑底小洞也抠掉：狐狸脚下紫色旋风的中间、右上叶子和蝴蝶结之间的缝。
for hx0, hy0, hx1, hy1 in ((300, 590, 460, 718), (1600, 40, 1720, 200)):
    for y in range(hy0, hy1):
        for x in range(hx0, hx1):
            if pad.getpixel((x + 1, y + 1)) == 255 and rgb[y, x].max() < 20:
                ImageDraw.floodfill(pad, (x + 1, y + 1), 128)
bg = np.asarray(pad)[1:-1, 1:-1] == 128
# 背景外沿 3px 是贴纸边和黑底混出来的过渡像素：亮度当透明度，再把颜色除回去，去掉一圈黑边。
near = np.asarray(Image.fromarray(bg.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(7))) > 0
band = near & ~bg
alpha = np.ones((H, W), np.float32)
alpha[bg] = 0
edge = np.clip(rgb.max(axis=2) / 235, 0, 1)
alpha[band] = edge[band]
safe = np.maximum(alpha, 1e-3)[..., None]
rgb = np.where(band[..., None], np.clip(rgb / safe, 0, 255), rgb)
rgb[bg] = 0
px = np.dstack([rgb, alpha * 255])

# 2. 中段换成标准列：左端到星星之后，右端从花瓣之前开始；接口两边 8px 渐变过去。
CUT_L, CUT_R = 846, 1380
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
img.resize((w // 2, h // 2), Image.LANCZOS).save(root / 'public' / 'danmaku' / 'bubbles' / 'xiaotang.png', optimize=True)

# 文字区：长条里面，左边从左端星星之后开始，右边到右下星星之前；竖直方向在长条内描边（209～587）里再留点边。
TL, TR, TT, TB = 850, 1495, 222, 574
print(f'size {w // 2}x{h // 2} ratio {w}/{h}')
print(f'cap: left {(CUT_L - x0) / w * 100:.2f} right {(x1 - CUT_R) / w * 100:.2f}')
print(f'box: left {(TL - x0) / w * 100:.2f} right {(x1 - TR) / w * 100:.2f} top {(TT - y0) / h * 100:.2f} bottom {(y1 - TB) / h * 100:.2f}')
