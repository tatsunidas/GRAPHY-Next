#!/usr/bin/env python3
"""箱の範囲を切り出して保存したシリーズを、アプリのコードを使わずに照合する。

    python verify-box-output.py <truth.json> <保存したシリーズのフォルダ> cx,cy,cz sx,sy,sz <間隔>

truth.json は make-regrid-phantom.py のもの（値は世界座標の 1 次関数）。標準出力に {"checks": [[名前, 真偽, 詳細]]} を書く。
"""
import glob
import json
import os
import re
import sys

import numpy as np
import pydicom

truth = json.load(open(sys.argv[1]))
files = glob.glob(os.path.join(sys.argv[2], "*"))
center = np.array([float(x) for x in sys.argv[3].split(",")])
size = np.array([float(x) for x in sys.argv[4].split(",")])
s = float(sys.argv[5])
checks = []


def chk(name, ok, detail=""):
    checks.append([name, bool(ok), str(detail)])


dss = [pydicom.dcmread(f) for f in files]
iop = np.array([float(x) for x in dss[0].ImageOrientationPatient])
rc, rr = iop[:3], iop[3:]
normal = np.cross(rc, rr)
dss.sort(key=lambda d: float(np.dot(normal, [float(x) for x in d.ImagePositionPatient])))
rows, cols = dss[0].Rows, dss[0].Columns
want = np.rint(size / s).astype(int)
chk("列×行×枚数が 大きさ/間隔", [cols, rows, len(dss)] == list(want), [cols, rows, len(dss), list(want)])
func = truth["func"]
jj, ii = np.meshgrid(np.arange(rows), np.arange(cols), indexing="ij")
worst, total, count = 0.0, np.zeros(3), 0
for ds in dss:
    ipp = np.array([float(x) for x in ds.ImagePositionPatient])
    row_mm, col_mm = [float(x) for x in ds.PixelSpacing]
    pos = ipp + ii[..., None] * col_mm * rc + jj[..., None] * row_mm * rr
    total += pos.reshape(-1, 3).sum(axis=0)
    count += rows * cols
    value = ds.pixel_array * float(ds.RescaleSlope) + float(ds.RescaleIntercept)
    exact = func["A"] * pos[..., 0] + func["B"] * pos[..., 1] + func["C"] * pos[..., 2] + func["D"]
    worst = max(worst, float(np.max(np.abs(value - exact))))
centroid = total / count
chk("ボクセル中心の重心が箱の中心", np.max(np.abs(centroid - center)) <= 1e-3, [list(centroid), list(center)])
limit = float(dss[0].RescaleSlope) / 2 + truth["slope"] / 2 + 1e-6
chk("値が世界座標の式どおり", worst <= limit, [worst, limit])
chk("間隔", all(np.allclose([float(x) for x in d.PixelSpacing], [s, s]) for d in dss), list(dss[0].PixelSpacing))
desc = str(dss[0].get("DerivationDescription", ""))
m = re.search(r"box center\(LPS mm\)=\(([^)]*)\) size\(mm\)=\(([^)]*)\)", desc)
ok = bool(m) and np.allclose([float(x) for x in m.group(1).split(",")], center, atol=1e-3) and np.allclose([float(x) for x in m.group(2).split(",")], size, atol=1e-3)
chk("説明の文字列に箱の数値が残る", ok, desc)
print(json.dumps({"checks": checks}))
