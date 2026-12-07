# 礼物墙头像框：把小萝卜给的三张黑底参考图（docs/avatar-frames/*-reference.jpg，500×500，
# 中间圆形镂空、底部丝带写着「总督」「舰长」「提督」）抠成透明 PNG：public/gift-wall/frames/<名字>.png
# 外面的黑底从四个角漫水抠掉，中间圆洞的黑底从中心漫水抠掉；边上一圈混了黑色的过渡像素按亮度变半透明并去掉黑边。
# 输出 256×256，顺便打印圆洞的圆心和半径（占图宽的比例），前端按这个把头像放进洞里。
# 需要 Pillow + numpy：python scripts/build-avatar-frames.py
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

root = Path(__file__).resolve().parent.parent
out = root / 'public' / 'gift-wall' / 'frames'
out.mkdir(parents=True, exist_ok=True)
SIZE = 256

for name in ('zongdu', 'tidu', 'jianzhang'):
    src = Image.open(root / 'docs' / 'avatar-frames' / f'{name}-reference.jpg').convert('RGB')
    W, H = src.size
    rgb = np.asarray(src).astype(np.float32)
    dark = (rgb.max(axis=2) < 40).astype(np.uint8) * 255
    pad = Image.new('L', (W + 2, H + 2), 255)
    pad.paste(Image.fromarray(dark), (1, 1))
    ImageDraw.floodfill(pad, (0, 0), 128)
    # 圆洞：从中心往外找第一块近黑色再漫水（洞被框围着，和外面不连通）
    cx, cy = W // 2, int(H * 0.46)
    if np.asarray(pad)[cy + 1, cx + 1] == 255:
        ImageDraw.floodfill(pad, (cx + 1, cy + 1), 64)
    mask = np.asarray(pad)[1:-1, 1:-1]
    bg = (mask == 128) | (mask == 64)
    hole = mask == 64
    near = np.asarray(Image.fromarray(bg.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5))) > 0
    band = near & ~bg
    alpha = np.ones((H, W), np.float32)
    alpha[bg] = 0
    edge = np.clip(rgb.max(axis=2) / 200, 0, 1)
    alpha[band] = edge[band]
    safe = np.maximum(alpha, 1e-3)[..., None]
    rgb = np.where(band[..., None], np.clip(rgb / safe, 0, 255), rgb)
    rgb[bg] = 0
    img = Image.fromarray(np.dstack([rgb, alpha * 255]).round().clip(0, 255).astype(np.uint8), 'RGBA')
    img.resize((SIZE, SIZE), Image.LANCZOS).save(out / f'{name}.png', optimize=True)
    # 圆洞多大：从中心往 8 个方向走，碰到框（不透明）就停
    def reach(dx, dy):
        x, y, k = cx, cy, 0
        while 0 <= x < W and 0 <= y < H and alpha[int(y), int(x)] < 0.5: x += dx; y += dy; k += 1
        return k
    l, r_, u, d = reach(-1, 0), reach(1, 0), reach(0, -1), reach(0, 1)
    hx, hy = cx + (r_ - l) / 2, cy + (d - u) / 2
    print(f'{name}: hole center ({hx / W:.3f}, {hy / H:.3f}) radius x {(l + r_) / 2 / W:.3f} y {(u + d) / 2 / H:.3f}')
