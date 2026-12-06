"""3D の初期窓の検査（viewer3dWindowCheck.ts）の、複製の作成と期待値の計測。

使い方:
  python3 -I viewer3dWindowFixture.py variant <元のディレクトリ> <出力ディレクトリ> [--strip-window]
      元の DICOM を複製する。UID（Study・Series・SOP）はすべて新しくする（同じ UID のまま直すと、アプリが古いメタデータを使うことがある）。
      --const-window C W を付けると、全スライスの窓を同じ値（モダリティ値）にする。
      --strip-window を付けると、WindowCenter・WindowWidth・VOILUTSequence を消す（コントラスト指定なし）。
  python3 -I viewer3dWindowFixture.py expected <ディレクトリ> [--scale S]
      標準出力へ JSON: 窓タグ（モダリティ値の中心・幅。無ければ null）、画素の最小・最大、
      画素の分布の両端 1/256 の位置（lo・hi。厳密な順序統計）。値は生のバイト × slope + intercept（× S）。
期待値は pydicom の pixel_array ではなく生のバイトから測る（BitsStored の宣言が誤っていても切り捨てない）。
"""
import argparse, glob, json, os
import numpy as np
import pydicom
from pydicom.uid import generate_uid

ap = argparse.ArgumentParser()
ap.add_argument("cmd"); ap.add_argument("src"); ap.add_argument("out", nargs="?")
ap.add_argument("--strip-window", action="store_true"); ap.add_argument("--const-window", nargs=2, type=float); ap.add_argument("--scale", type=float, default=1.0)
a = ap.parse_args()
files = sorted(f for f in glob.glob(os.path.join(a.src, "**", "*"), recursive=True) if os.path.isfile(f))

if a.cmd == "variant":
    os.makedirs(a.out, exist_ok=True)
    study, series = generate_uid(), generate_uid()
    n = 0
    for f in files:
        try:
            ds = pydicom.dcmread(f, force=True)
        except Exception:
            continue
        if "SOPInstanceUID" not in ds:
            continue
        ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
        ds.SOPInstanceUID = generate_uid()
        ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
        if a.strip_window:
            for k in ("WindowCenter", "WindowWidth", "VOILUTSequence", "WindowCenterWidthExplanation"):
                if k in ds:
                    del ds[k]
        if a.const_window:
            ds.WindowCenter, ds.WindowWidth = a.const_window  # 全スライスで同じ窓（シリーズ全体のコントラスト指定）
        ds.save_as(os.path.join(a.out, f"{n:04d}.dcm"))
        n += 1
    print(json.dumps({"count": n}))
else:
    vals, tag, tags = [], None, []
    for f in files:
        ds = pydicom.dcmread(f, force=True)
        if "PixelData" not in ds:
            continue
        dt = np.dtype("<i2" if ds.PixelRepresentation else "<u2") if ds.BitsAllocated == 16 else None
        if dt is None:
            raise SystemExit("BitsAllocated != 16 は未対応")
        raw = np.frombuffer(ds.PixelData, dtype=dt).astype(np.float64)
        v = raw * float(ds.get("RescaleSlope", 1)) + float(ds.get("RescaleIntercept", 0))
        vals.append(v * a.scale)
        if "WindowCenter" in ds and "WindowWidth" in ds:
            c0, w0 = ds.WindowCenter, ds.WindowWidth
            tags.append((float(c0[0] if isinstance(c0, (list, pydicom.multival.MultiValue)) else c0), float(w0[0] if isinstance(w0, (list, pydicom.multival.MultiValue)) else w0)))
        else:
            tags.append(None)
        if tag is None and "WindowCenter" in ds and "WindowWidth" in ds:
            c, w = ds.WindowCenter, ds.WindowWidth
            c = float(c[0] if isinstance(c, (list, pydicom.multival.MultiValue)) else c)
            w = float(w[0] if isinstance(w, (list, pydicom.multival.MultiValue)) else w)
            tag = {"center": c * a.scale, "width": w * a.scale}
    allv = np.sort(np.concatenate(vals))
    n = len(allv)
    f = 1 / 256
    print(json.dumps({"tag": tag, "min": float(allv[0]), "max": float(allv[-1]),
                      "lo": float(allv[int(np.floor(f * (n - 1)))]), "hi": float(allv[int(np.ceil((1 - f) * (n - 1)))]),
                      "count": n, "tagConst": bool(tags) and all(t is not None and t == tags[0] for t in tags),
                      "sens": {str(d): [float(allv[int(np.floor((1 / d) * (n - 1)))]), float(allv[int(np.ceil((1 - 1 / d) * (n - 1)))])] for d in (64, 128, 256, 512, 1024)}}))
