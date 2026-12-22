"""合成 CT（make-ct-quant-phantom.py）を 40〜70 HU で切った塗りの、凸包の期待画素数を scikit-image で数える。

アプリと別の実装。使い方: python3 hull-expect.py <phantom ディレクトリ>
"""
import json
import sys
from pathlib import Path

import numpy as np
import pydicom
from skimage.measure import label
from skimage.morphology import convex_hull_image

files = [pydicom.dcmread(p) for p in Path(sys.argv[1]).rglob("*") if p.is_file() and p.suffix != ".json"]
files.sort(key=lambda d: float(d.ImagePositionPatient[2]))
hu = np.stack([d.pixel_array * float(d.RescaleSlope) + float(d.RescaleIntercept) for d in files])
fg = (hu >= 40) & (hu <= 70)


def hull(a, per_object):
    if not a.any():
        return a
    if not per_object:
        return convex_hull_image(a)
    lab = label(a, connectivity=a.ndim)
    out = np.zeros_like(a)
    for i in range(1, lab.max() + 1):
        out |= convex_hull_image(lab == i)
    return out


print(json.dumps({
    "source": int(fg.sum()),
    "all2d": int(sum(hull(s, False).sum() for s in fg)),
    "each2d": int(sum(hull(s, True).sum() for s in fg)),
    "all3d": int(hull(fg, False).sum()),
    "each3d": int(hull(fg, True).sum()),
}))
