#!/usr/bin/env python3
"""保管庫から取り出したマップ（Parametric Map）を、合成データの真値と突き合わせる。

使い方: check-mr-recon-dicom.py <dicom> <管のマスクの .cfl の名前（拡張子なし）> <r2s|b0|t1> [撮像視野 mm]
        check-mr-recon-dicom.py <dicom> <BART 単体で再構成した画像の .cfl の名前（拡張子なし）> exact [撮像視野 mm]
          … 画像（絶対値）が、BART 単体の結果の絶対値と全画素で一致する（差 0）かを見る。
- Float Pixel Data を生のバイトで読む（値なし＝NaN が残っていることを見る）。
- 管ごとの中央値を真値と比べる（R2*・T1 は 5% 以内、B0 は 2 Hz 以内）。
- 向きは 1 つに決まっている: DICOM の [行, 列] = BART の画素 [y, x]（プラグインの窓のプレビューと同じ並び）。
  生データに向きは無いので、IOP (1,0,0,0,1,0)・原点 0 は仮の値で、そのことが ImageComments に残る。
"""
import sys

import numpy as np
import pydicom

# 呼ぶ側は UTF-8 で読む。Windows の既定（cp932）のままだと文が化け、呼ぶ側の文字列の照合（「256×256」）も外れる。
sys.stdout.reconfigure(encoding="utf-8")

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


# read_cfl は [x, y] の順に読むので、DICOM の [行, 列] = [y, x] はこの表の「転置」にあたる。
EXPECTED = "転置"


def geometry_value(ds, sequence, name):
    """Parametric Map の幾何は、機能グループ（共通か、フレームごと）の中にある。"""
    for groups in ("SharedFunctionalGroupsSequence", "PerFrameFunctionalGroupsSequence"):
        for item in ds.get(groups, []):
            for sub in item.get(sequence, []):
                if name in sub:
                    return [float(v) for v in sub[name].value]
    return [float(v) for v in ds.get(name, [])]


def check_geometry(ds, check, fov):
    iop = geometry_value(ds, "PlaneOrientationSequence", "ImageOrientationPatient")
    ipp = geometry_value(ds, "PlanePositionSequence", "ImagePositionPatient")
    spacing = geometry_value(ds, "PixelMeasuresSequence", "PixelSpacing")
    check(iop == [1, 0, 0, 0, 1, 0], f"IOP は 1,0,0,0,1,0（{iop}）")
    check(ipp == [0, 0, 0], f"IPP は 0,0,0（{ipp}）")
    ok = len(spacing) == 2 and min(spacing) > 0
    if ok and fov:
        ok = abs(spacing[0] * int(ds.Rows) - fov) < 1e-3 and abs(spacing[1] * int(ds.Columns) - fov) < 1e-3
    check(ok, f"PixelSpacing は撮像視野 ÷ 画素数（{spacing}、視野 {fov or '指定なし'}）")
    comment = str(ds.get("ImageComments", ""))
    check("assumed" in comment and "NOT from the source" in comment, f"向きが仮の値であることが ImageComments にある: {comment}")


def exact(path, ref_base, fov=None):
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
    check_geometry(ds, check, fov)
    best = None
    diffs = []
    for name, f in ORIENTATIONS:
        v = f(img)
        if v.shape != ref.shape:
            continue
        d = float(np.max(np.abs(v.astype(np.float64) - ref.astype(np.float64))))
        diffs.append((name, d))
        if d == 0.0 and name == EXPECTED:
            best = name
    check(best is not None, "全画素が、決まった向き（DICOM [行, 列] = BART [y, x]）で BART 単体の結果と一致する（差 0）: " + "、".join(f"{n} {d:.3g}" for n, d in diffs))
    if best:
        others = [d for n, d in diffs if n != best]
        # 比較が効いていることの確認: ほかの向きでは差が出る（対称な画像で素通りしていない）。
        check(len(others) > 0 and min(others) > 0, f"ほかの向きでは一致しない（最小の差 {min(others) if others else 0:.3g}）")
    return 1 if fails else 0


def exact_real(path, ref_base, scale, fov=None):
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
    check_geometry(ds, check, fov)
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
    check(zero == [EXPECTED], "値のある全画素が、決まった向きだけで一致する（差 0）: " + "、".join(f"{n} {d:.3g}" for n, d in diffs))
    return 1 if fails else 0


def main():
    if len(sys.argv) >= 4 and sys.argv[3] == "exact":
        return exact(sys.argv[1], sys.argv[2], float(sys.argv[4]) if len(sys.argv) > 4 else None)
    if len(sys.argv) >= 5 and sys.argv[3] == "exact-real":
        return exact_real(sys.argv[1], sys.argv[2], float(sys.argv[4]), float(sys.argv[5]) if len(sys.argv) > 5 else None)
    path, mask_base, kind = sys.argv[1:4]
    fov = float(sys.argv[4]) if len(sys.argv) > 4 else None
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

    check_geometry(ds, check, fov)
    masks = np.abs(read_cfl(mask_base)) > 0.5
    best = None
    for name, f in ORIENTATIONS:
        v = f(img)
        if name != EXPECTED or v.shape != masks.shape[:2]:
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
    check(best is not None, f"管 11 本の中央値が、決まった向き（DICOM [行, 列] = BART [y, x]）で真値と合う（{kind}）")
    if best is None:
        for name, f in ORIENTATIONS:
            v = f(img)
            if v.shape == masks.shape[:2]:
                print(f"    {name}: " + " ".join(f"{np.nanmedian(v[erode(masks[..., k])]):.1f}" for k in range(11)))
        print("    真値:   " + " ".join(str(t) for t in truth))
    if best:
        print("    中央値: " + " ".join(f"{m:.2f}" for m in best[1]))
        print("    真値:   " + " ".join(str(t) for t in truth))
    return 1 if fails else 0


sys.exit(main())
