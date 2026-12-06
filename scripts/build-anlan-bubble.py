# 用参考图生成弹幕姬「安澜专属气泡」九宫格素材：public/danmaku/bubbles/anlan.png
# 参考图本身是透明底：左边戴雷锋帽、穿红花棉袄甩手绢的眼镜少女，右边红底金边的花布框，右上一朵大牡丹，左下一朵牡丹。
# 框的上沿左段是星星、右段是小牡丹花枝，下沿一路星星；只有少女右手手绢和上沿花枝之间那一小段是干净的，
# 就把这段（CUT_L～CUT_R）换成每行取中位数的「标准列」，border-image 拉多长都一模一样，两端原样不变形。
# 手绢右下那道紫色飘带的尾巴伸进了右端一点，也用标准列盖掉（只盖粉色里面，不动下沿的星星）。
# 改了图要换文件名（PNG 缓存一天），并在 lib/danmaku.cjs 的 RETIRED_IMAGES 里登记旧名字。
# 需要 Pillow + numpy：python scripts/build-anlan-bubble.py
from pathlib import Path
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent.parent
src = Image.open(root / 'docs' / 'danmaku-bubbles' / 'anlan-reference.webp').convert('RGBA')
W, H = src.size  # 1672×941
px = np.asarray(src).astype(np.float32)
# 原图里面的粉色只有 253 的不透明度，透明背景上会透一点点：几乎不透明的都改成完全不透明。
px[..., 3] = np.where(px[..., 3] >= 245, 255, px[..., 3])

# 1. 中段换成标准列，接口两边渐变过去（粉色里面渐变宽一点，让飘带尾巴淡出去）。
CUT_L, CUT_R = 890, 936
col = np.median(px[:, CUT_L:CUT_R], axis=1)
# 粉色里面（上沿内侧 320 到下沿内侧 742）那几行，切口处有飘带经过：改用中间干净的粉色（980～1200）取中位数，不然拉长后会多出一道紫线。
TAIL_X1, IN_T, IN_B = 968, 320, 742
col[IN_T:IN_B] = np.median(px[IN_T:IN_B, 980:1200], axis=1)
px[:, CUT_L:CUT_R] = col[:, None]
# 飘带尾巴：右端 936～968 粉色里面也盖掉
px[IN_T:IN_B, CUT_R:TAIL_X1] = col[IN_T:IN_B, None]
B = 10
for k in range(B):
    t = (k + 0.5) / B
    px[:, CUT_L - B + k] = px[:, CUT_L - B + k] * (1 - t) + col * t
    px[:IN_T, CUT_R + B - 1 - k] = px[:IN_T, CUT_R + B - 1 - k] * (1 - t) + col[:IN_T] * t
    px[IN_B:, CUT_R + B - 1 - k] = px[IN_B:, CUT_R + B - 1 - k] * (1 - t) + col[IN_B:] * t
    px[IN_T:IN_B, TAIL_X1 + B - 1 - k] = px[IN_T:IN_B, TAIL_X1 + B - 1 - k] * (1 - t) + col[IN_T:IN_B] * t
img = Image.fromarray(px.round().clip(0, 255).astype(np.uint8), 'RGBA')

x0, y0, x1, y1 = Image.fromarray(((px[..., 3] > 8) * 255).astype(np.uint8)).getbbox()
x0, y0, x1, y1 = max(0, x0 - 4), max(0, y0 - 4), min(W, x1 + 4), min(H, y1 + 4)
x0 -= (CUT_L - x0) % 2; x1 += (x1 - CUT_R) % 2; y1 += (y1 - y0) % 2   # 缩小一半后切线还在整像素上
img = img.crop((x0, y0, x1, y1))
w, h = img.size
img.resize((w // 2, h // 2), Image.LANCZOS).save(root / 'public' / 'danmaku' / 'bubbles' / 'anlan.png', optimize=True)

# 文字区：左边从手绢右边开始，右边到右下小漩涡之前；竖直方向在粉色里面居中，高度占比和别的气泡差不多（约 52%），整只气泡就一样高。
TL, TR, TT, TB = 892, 1560, 345, 700
print(f'size {w // 2}x{h // 2} ratio {w}/{h}')
print(f'cap: left {(CUT_L - x0) / w * 100:.2f} right {(x1 - CUT_R) / w * 100:.2f}')
print(f'box: left {(TL - x0) / w * 100:.2f} right {(x1 - TR) / w * 100:.2f} top {(TT - y0) / h * 100:.2f} bottom {(y1 - TB) / h * 100:.2f}')
