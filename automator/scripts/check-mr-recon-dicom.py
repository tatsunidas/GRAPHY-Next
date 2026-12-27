#!/usr/bin/env python3
"""保管庫から取り出したマップ（Parametric Map）を、合成データの真値と突き合わせる。

使い方: check-mr-recon-dicom.py <dicom> <管のマスクの .cfl の名前（拡張子なし）> <r2s|b0|t1>
        check-mr-recon-dicom.py <dicom> <BART 単体で再構成した画像の .cfl の名前（拡張子なし）> exact
          … 画像（絶対値）が、BART 単体の結果の絶対値と全画素で一致する（差 0）向きがあるかを見る。
- Float Pixel Data を生のバイトで読む（値なし＝NaN が残っていることを見る）。
- 管ごとの中央値を真値と比べる（R2*・T1 は 5% 以内、B0 は 2 Hz 以内）。生データには向きが無いので、
  反転・転置の 8 通りのうち全部の管が合う向きがあるかを見て、その向きを表示する。
"""
import sys

import numpy as np
import pydicom

R2S = [30, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
B0 = [0, -20, -15, -10, -5, 0, 5, 10, 15, 20, 8]
T1 = [1000, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 3000]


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


ORIENTATIONS = [
    ("そのまま", lambda a: a), ("転置", lambda a: a.T), ("上下反転", lambda a: a[::-1]), ("左右反転", lambda a: a[:, ::-1]),
    ("180°回転", lambda a: a[::-1, ::-1]), ("転置＋上下反転", lambda a: a.T[::-1]), ("転置＋左右反転", lambda a: a.T[:, ::-1]),
    ("転置＋180°回転", lambda a: a.T[::-1, ::-1]),
]


def exact(path, ref_base):
    """保管庫の画像（Float Pixel Data）が、BART 単体の結果の絶対値と全画素で一致するか。"""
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
    img = np.frombuffer(ds.FloatPixelData, dtype="<f4").reshape(rows, cols)
    ref_c = read_cfl(ref_base)
    # プラグインと同じ計算（倍精度で絶対値を取り、float32 に丸める）。
    ref = np.hypot(ref_c.real.astype(np.float64), ref_c.imag.astype(np.float64)).astype(np.float32)
    check(ref.ndim == 2 and ref.size == img.size, f"画素の数が同じ（DICOM {rows}×{cols}、BART {ref.shape}）")
    check(float(ref.max()) > 0 and float(np.ptp(ref)) > 0, f"BART 単体の画像に中身がある（最大 {float(ref.max()):.4g}）")
    check(not np.isnan(img).any(), "画像に値なし（NaN）が無い")
    check(str(ds.get("PatientID", "")) == "MRRECON-CHECK", f"患者 ID: {ds.get('PatientID', '')}")
    best = None
    diffs = []
    for name, f in ORIENTATIONS:
        v = f(img)
        if v.shape != ref.shape:
            continue
        d = float(np.max(np.abs(v.astype(np.float64) - ref.astype(np.float64))))
        diffs.append((name, d))
        if d == 0.0 and best is None:
            best = name
    check(best is not None, "全画素が BART 単体の結果と一致する（差 0）向きがある: " + "、".join(f"{n} {d:.3g}" for n, d in diffs))
    if best:
        others = [d for n, d in diffs if n != best]
        print(f"    向き: {best}（BART は画素 [x, y]、DICOM は [行, 列]）")
        # 比較が効いていることの確認: ほかの向きでは差が出る（対称な画像で素通りしていない）。
        check(len(others) > 0 and min(others) > 0, f"ほかの向きでは一致しない（最小の差 {min(others) if others else 0:.3g}）")
    return 1 if fails else 0


def exact_real(path, ref_base, scale):
    """保管庫のマップ（値なしは NaN）の値のある全画素が、BART 単体の結果の実部 × scale と一致するか。"""
    ds = pydicom.dcmread(path)
    img = np.frombuffer(ds.FloatPixelData, dtype="<f4").reshape(int(ds.Rows), int(ds.Columns))
    # プラグインと同じ計算（float32 の実部に float32 の係数を掛ける）。
    ref = np.squeeze(read_cfl(ref_base)).real.astype(np.float32) * np.float32(scale)
    fails = []

    def check(ok, label):
        print(f"  [{'ok  ' if ok else 'FAIL'}] {label}")
        if not ok:
            fails.append(label)

    check(ref.ndim == 2 and ref.size == img.size, f"画素の数が同じ（DICOM {img.shape}、BART {ref.shape}）")
    ok = np.isfinite(img)
    check(int(ok.sum()) > 100 and int((~ok).sum()) > 0, f"値のある画素 {int(ok.sum())}、値なし {int((~ok).sum())}")
    diffs = []
    for name, f in ORIENTATIONS:
        v = f(img)
        if v.shape != ref.shape:
            continue
        m = np.isfinite(v)
        diffs.append((name, float(np.max(np.abs(v[m].astype(np.float64) - ref[m].astype(np.float64))))))
    zero = [n for n, d in diffs if d == 0.0]
    check(len(zero) == 1, "値のある全画素が一致する（差 0）向きが 1 つだけある: " + "、".join(f"{n} {d:.3g}" for n, d in diffs))
    return 1 if fails else 0


def main():
    if len(sys.argv) >= 4 and sys.argv[3] == "exact":
        return exact(sys.argv[1], sys.argv[2])
    if len(sys.argv) >= 5 and sys.argv[3] == "exact-real":
        return exact_real(sys.argv[1], sys.argv[2], float(sys.argv[4]))
    path, mask_base, kind = sys.argv[1:4]
    truth, tol, unit = {"r2s": (R2S, None, "1/s"), "b0": (B0, 2.0, "Hz"), "t1": (T1, None, "ms")}[kind]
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
    for name, f in ORIENTATIONS:
        v = f(img)
        if v.shape != masks.shape[:2]:
            continue
        med = []
        for k in range(11):
            m = erode(masks[..., k])
            x = v[m]
            x = x[~np.isnan(x)]
            # 管の内側（縁から 3 画素を除く）の 9 割以上に値があり、30 画素以上あるときだけ中央値を出す
            # （128 画素の画像では、管の内側は約 50 画素）。
            total = int(m.sum())
            med.append(float(np.median(x)) if x.size >= 30 and x.size >= 0.9 * total else float("nan"))
        ok = all(abs(med[k] - truth[k]) <= (tol if tol is not None else 0.05 * truth[k]) for k in range(11))
        if ok:
            best = (name, med)
            break
    check(best is not None, f"管 11 本の中央値が真値と合う向きがある（{kind}）")
    if best is None:
        for name, f in ORIENTATIONS:
            v = f(img)
            if v.shape == masks.shape[:2]:
                print(f"    {name}: " + " ".join(f"{np.nanmedian(v[erode(masks[..., k])]):.1f}" for k in range(11)))
        print("    真値:   " + " ".join(str(t) for t in truth))
    if best:
        print(f"    向き: {best[0]}（マスクは画素 [x, y]、DICOM は [行, 列]）")
        print("    中央値: " + " ".join(f"{m:.2f}" for m in best[1]))
        print("    真値:   " + " ".join(str(t) for t in truth))
    return 1 if fails else 0


sys.exit(main())
