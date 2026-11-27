# 用参考图生成弹幕姬「小企鹅专属气泡」九宫格素材：public/danmaku/bubbles/xiaoqie.png
# 参考图已经是透明底：左边骑小摩托的仓鼠贴纸（带「鼠鼠来啰」字）、右边奶油色圆角长条，右上角两个高光。
# 中间的长条只有上下描边，border-image 直接拉长这一段，仓鼠和右端圆头、高光原样不变形。
# 改了图要换文件名（PNG 缓存一天），并在 lib/danmaku.cjs 的 RETIRED_IMAGES 里登记旧名字。
# 需要 Pillow + numpy：python scripts/build-xiaoqie-bubble.py
from pathlib import Path
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent.parent
img = Image.open(root / 'docs' / 'danmaku-bubbles' / 'xiaoqie-reference.webp').convert('RGBA')
W, H = img.size  # 2000×667
a = np.asarray(img)[..., 3]

CUT_L, CUT_R = 720, 1690      # 两端固定部分：左端到仓鼠贴纸外框之后，右端从高光之前开始
# 原图描边有一两像素的抖动：中间这段换成每行取中位数的「标准列」，拉多长都一模一样；接口两边 8px 渐变过去。
px = np.asarray(img).astype(np.float32)
col = np.median(px[:, CUT_L:CUT_R], axis=1)
px[:, CUT_L:CUT_R] = col[:, None]
B = 8
for k in range(B):
    t = (k + 0.5) / B
    px[:, CUT_L - B + k] = px[:, CUT_L - B + k] * (1 - t) + col * t
    px[:, CUT_R + B - 1 - k] = px[:, CUT_R + B - 1 - k] * (1 - t) + col * t
img = Image.fromarray(px.round().clip(0, 255).astype(np.uint8), 'RGBA')

x0, y0, x1, y1 = Image.fromarray(((a > 8) * 255).astype(np.uint8)).getbbox()
x0, y0, x1, y1 = max(0, x0 - 4), max(0, y0 - 4), min(W, x1 + 4), min(H, y1 + 4)
x0 -= (CUT_L - x0) % 2; x1 += (x1 - CUT_R) % 2; y1 += (y1 - y0) % 2   # 缩小一半后切线还在整像素上
img = img.crop((x0, y0, x1, y1))
w, h = img.size
img.resize((w // 2, h // 2), Image.LANCZOS).save(root / 'public' / 'danmaku' / 'bubbles' / 'xiaoqie.png', optimize=True)

# 文字区：长条里面，左边从仓鼠贴纸外框右侧开始，右边到圆头之前；竖直方向长条描边内侧再留点边。
TL, TR, TT, TB = 690, 1850, 200, 540
print(f'size {w // 2}x{h // 2} ratio {w}/{h}')
print(f'cap: left {(CUT_L - x0) / w * 100:.2f} right {(x1 - CUT_R) / w * 100:.2f}')
print(f'box: left {(TL - x0) / w * 100:.2f} right {(x1 - TR) / w * 100:.2f} top {(TT - y0) / h * 100:.2f} bottom {(y1 - TB) / h * 100:.2f}')
