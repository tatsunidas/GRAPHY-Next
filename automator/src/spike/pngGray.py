"""画像の (x, y) 周りの平均の灰色（0〜255）を出す。使い方: python3 -I pngGray.py <png> <x> <y> [半径]"""
import sys
from PIL import Image
import numpy as np
im = np.asarray(Image.open(sys.argv[1]).convert("RGB")).astype(float)
x, y = int(sys.argv[2]), int(sys.argv[3])
r = int(sys.argv[4]) if len(sys.argv) > 4 else 6
p = im[y - r:y + r + 1, x - r:x + r + 1].reshape(-1, 3)
print(round(float(p.mean()), 1), round(float(abs(p[:, 0] - p[:, 2]).mean()), 1))
