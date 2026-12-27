#!/usr/bin/env python3
"""保管庫から取り出したマップ（Parametric Map）を、合成データの真値と突き合わせる。

使い方: check-mr-recon-dicom.py <dicom> <管のマスクの .cfl の名前（拡張子なし）> <r2s|b0>
- Float Pixel Data を生のバイトで読む（値なし＝NaN が残っていることを見る）。
- 管ごとの中央値を真値と比べる（R2* は 5% 以内、B0 は 2 Hz 以内）。生データには向きが無いので、
  反転・転置の 8 通りのうち全部の管が合う向きがあるかを見て、その向きを表示する。
"""
import sys

import numpy as np
import pydicom

R2S = [30, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
B0 = [0, -20, -15, -10, -5, 0, 5, 10, 15, 20, 8]


def read_cfl(base):
    dims = [int(x) for x in open(base + ".hdr").read().split("\n")[1].split()]
    shape = [d for d in dims if d > 1]
    return np.fromfile(base + ".cfl", dtype=np.complex64).reshape(shape, order="F")


def erode(mask, r=3):
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            out &= np.roll(np.roll(mask, dy, 0), dx, 1)
    return out


def main():
    path, mask_base, kind = sys.argv[1:4]
    truth, tol = (R2S, None) if kind == "r2s" else (B0, 2.0)
    unit = "1/s" if kind == "r2s" else "Hz"
    ds = pydicom.dcmread(path)
    fails = []

    def check(ok, label):
        print(f"  [{'ok  ' if ok else 'FAIL'}] {label}")
        if not ok:
            fails.append(label)

    check(ds.SOPClassUID == "1.2.840.10008.5.1.4.1.1.30", f"SOP クラスは Parametric Map（{ds.SOPClassUID}）")
    check("FloatPixelData" in ds, "Float Pixel Data がある")
    if "FloatPixelData" not in ds:
        return 1
    rows, cols = int(ds.Rows), int(ds.Columns)
    raw = np.frombuffer(ds.FloatPixelData, dtype="<f4")
    check(raw.size == rows * cols, f"画素の数が 行×列（{rows}×{cols}）と合う: {raw.size}")
    img = raw.reshape(rows, cols)
    nan = int(np.isnan(img).sum())
    check(0 < nan < img.size, f"値なし（NaN）の画素が残っている: {nan} / {img.size}")
    corner = np.concatenate([img[:16, :16].ravel(), img[:16, -16:].ravel(), img[-16:, :16].ravel(), img[-16:, -16:].ravel()])
    check(int(np.isnan(corner).sum()) >= 1000, f"四隅（物体の外）は値なし: {int(np.isnan(corner).sum())} / 1024")
    text = str(ds)
    check(unit in text, f"単位（{unit}）がデータセットに書かれている")
    check(str(ds.get("PatientID", "")) == "MRRECON-CHECK", f"患者 ID: {ds.get('PatientID', '')}")

    masks = np.abs(read_cfl(mask_base)) > 0.5
    best = None
    for name, f in [
        ("そのまま", lambda a: a), ("転置", lambda a: a.T), ("上下反転", lambda a: a[::-1]), ("左右反転", lambda a: a[:, ::-1]),
        ("180°回転", lambda a: a[::-1, ::-1]), ("転置＋上下反転", lambda a: a.T[::-1]), ("転置＋左右反転", lambda a: a.T[:, ::-1]),
        ("転置＋180°回転", lambda a: a.T[::-1, ::-1]),
    ]:
        v = f(img)
        if v.shape != masks.shape[:2]:
            continue
        med = []
        for k in range(11):
            m = erode(masks[..., k])
            x = v[m]
            x = x[~np.isnan(x)]
            med.append(float(np.median(x)) if x.size > 50 else float("nan"))
        ok = all(abs(med[k] - truth[k]) <= (tol if tol is not None else 0.05 * truth[k]) for k in range(11))
        if ok:
            best = (name, med)
            break
    check(best is not None, f"管 11 本の中央値が真値と合う向きがある（{kind}）")
    if best:
        print(f"    向き: {best[0]}（マスクは画素 [x, y]、DICOM は [行, 列]）")
        print("    中央値: " + " ".join(f"{m:.2f}" for m in best[1]))
        print("    真値:   " + " ".join(str(t) for t in truth))
    return 1 if fails else 0


sys.exit(main())
