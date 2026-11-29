"""小游戏素材处理：把生图工具（Grok Bot 的画师小墨）画的白底图抠成透明 webp，裁掉空白，缩到画面用的大小并压缩。

用法：python scripts/game-art.py dice|blackjack [原图文件夹] [输出文件夹]
默认从 work/<游戏>-art 读，写到 public/<游戏>/assets。
背景色取图片四条边上最常见的颜色（一般是白色），从边缘往里漫水填充，
和背景色接近的连通像素变透明，靠近物体的一圈按色差做半透明，边缘不发白。
背景图（bg-*）只缩放不抠图。
每张图最长边缩到画面上显示尺寸的两倍左右（高清屏、放大的 OBS 里也清楚），webp 有损压缩。
"""
import sys, os, re
from collections import Counter, deque
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAMES = {
    'dice': {
        'edge': {'cup': 560, 'plate': 960, 'cup-plate': 640, 'puff': 360, 'sparkle': 128, 'crown': 128, 'trophy': 80,
                 'firework': 480, 'lantern': 200, 'banner': 720, 'die-': 224},
        'square': ('die-',),  # 骰子放进正方形画布，6 张一样大
        'skip': ('cup-plate', 'die-roll-', 'lantern'),  # 画了但游戏里没用上的，不放进安装包
    },
    'blackjack': {
        'edge': {'card-back': 340, 'card-front': 340, 'face-': 260, 'suit-': 140, 'dealer': 480, 'bust': 400, 'blackjack': 400,
                 'crown': 96, 'skull': 96, 'trophy': 80, 'candle': 320, 'raven': 180, 'title-plate': 640},
        'square': (),
        'skip': ('dealer', 'candle'),  # 庄家位置用主播头像；背景里已经画了蜡烛
    },
}
QUALITY, BG_QUALITY = 80, 78
NAME = re.compile(r'^[a-z][a-z0-9-]*$')
HARD, SOFT = 38, 80  # 和背景的色差：小于 HARD 直接透明，HARD～SOFT 之间半透明


def background(img):
    w, h = img.size
    px = img.load()
    edge = [px[x, 0] for x in range(w)] + [px[x, h - 1] for x in range(w)] + [px[0, y] for y in range(h)] + [px[w - 1, y] for y in range(h)]
    q = Counter((r // 8 * 8, g // 8 * 8, b // 8 * 8) for r, g, b, *_ in edge)
    return q.most_common(1)[0][0]


def cutout(img):
    img = img.convert('RGBA')
    w, h = img.size
    px = img.load()
    br, bg_, bb = background(img)
    dist = lambda p: max(abs(p[0] - br), abs(p[1] - bg_), abs(p[2] - bb))
    seen = bytearray(w * h)
    todo = deque()
    for x in range(w):
        todo.append((x, 0)); todo.append((x, h - 1))
    for y in range(h):
        todo.append((0, y)); todo.append((w - 1, y))
    while todo:
        x, y = todo.popleft()
        i = y * w + x
        if seen[i]:
            continue
        seen[i] = 1
        p = px[x, y]
        d = dist(p)
        if d >= SOFT:
            continue
        if d < HARD:
            px[x, y] = (p[0], p[1], p[2], 0)
        else:
            a = int(255 * (d - HARD) / (SOFT - HARD))
            px[x, y] = (p[0], p[1], p[2], min(p[3], a))
            continue  # 半透明的边缘不再往里扩，免得吃进物体里的浅色
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx]:
                todo.append((nx, ny))
    box = img.getchannel('A').point(lambda a: 255 if a > 24 else 0).getbbox()
    if box:
        pad = max(2, (box[2] - box[0]) // 100)
        img = img.crop((max(0, box[0] - pad), max(0, box[1] - pad), min(w, box[2] + pad), min(h, box[3] + pad)))
    return img


def square(img):
    w, h = img.size
    side = max(w, h)
    canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - w) // 2, (side - h) // 2))
    return canvas


def fit(img, edge):
    w, h = img.size
    s = edge / max(w, h)
    return img.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS) if s < 1 else img


def edge_of(conf, stem):
    for key, value in conf['edge'].items():
        if stem == key or (key.endswith('-') and stem.startswith(key)):
            return value
    return 400


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    game = sys.argv[1] if len(sys.argv) > 1 else ''
    if game not in GAMES:
        sys.exit('用法：python scripts/game-art.py ' + '|'.join(GAMES))
    conf = GAMES[game]
    src = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'work', game + '-art')
    dst = sys.argv[3] if len(sys.argv) > 3 else os.path.join(ROOT, 'public', game, 'assets')
    os.makedirs(dst, exist_ok=True)
    done, total = [], 0
    for file in sorted(os.listdir(src)):
        stem, ext = os.path.splitext(file)
        if ext.lower() not in ('.png', '.jpg', '.jpeg', '.webp') or not NAME.match(stem) or any(stem.startswith(p) for p in conf['skip']):
            continue
        img = Image.open(os.path.join(src, file))
        target = os.path.join(dst, stem + '.webp')
        if stem.startswith('bg-'):
            out = img.convert('RGB').resize((1280, 720), Image.LANCZOS)
            out.save(target, 'WEBP', quality=BG_QUALITY, method=6)
        else:
            cut = cutout(img)
            if any(stem.startswith(p) for p in conf['square']):
                cut = square(cut)
            out = fit(cut, edge_of(conf, stem))
            out.save(target, 'WEBP', quality=QUALITY, method=6, alpha_quality=90)
        size = os.path.getsize(target)
        total += size
        done.append(f'{stem:14} {out.size[0]:>4}x{out.size[1]:<4} {size // 1024:>4} KB')
    print('\n'.join(done) or '没有找到素材')
    print(f'合计 {total // 1024} KB')


if __name__ == '__main__':
    main()
