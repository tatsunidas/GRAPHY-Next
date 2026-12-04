"""LUT 詳細設定を CT 以外のモダリティで検証するスパイク（lutModalityCheck.ts）の、サンプルの切り出しと期待値の計測。

使い方: python3 -I lutModalitySamples.py <元のディレクトリ> <Modality> <枚数> <出力ディレクトリ> [--series-contains 文字列]
  元のディレクトリから、指定の Modality の最大のシリーズを選び、中央付近の連続した <枚数> を出力へ**コピー**する（元は変えない）。
  標準出力へ JSON: 各スライスの校正値（生バイト × slope + intercept）の最小・最大、シリーズ（コピーした分）全体の最小・最大、性質。
  期待値は pydicom の `pixel_array` ではなく、**生のバイト**から測る（BitsStored の宣言が誤っていても切り捨てない）。
画素・患者情報は出力しない（性質と数値の範囲だけ）。
"""
import argparse, collections, glob, json, os, shutil, sys
import numpy as np
import pydicom

ap = argparse.ArgumentParser()
ap.add_argument("src"); ap.add_argument("modality"); ap.add_argument("n", type=int); ap.add_argument("out")
ap.add_argument("--series-contains", default="")
a = ap.parse_args()

files = [f for f in glob.glob(os.path.join(a.src, "**", "*"), recursive=True) if os.path.isfile(f)] if os.path.isdir(a.src) else [a.src]
series = collections.defaultdict(list)
for f in files:
    try:
        ds = pydicom.dcmread(f, stop_before_pixels=True, force=True)
    except Exception:
        continue
    if ds.get("Modality") != a.modality or "SeriesInstanceUID" not in ds:
        continue
    if a.series_contains and a.series_contains not in str(ds.get("SeriesDescription", "")):
        continue
    series[str(ds.SeriesInstanceUID)].append((f, ds))
if not series:
    print(json.dumps({"error": "該当なし"})); sys.exit(2)
uid = max(series, key=lambda k: len(series[k]))
items = series[uid]
def order(it):
    ds = it[1]
    ipp = ds.get("ImagePositionPatient")
    return (float(ipp[2]) if ipp else 0.0, int(ds.get("InstanceNumber", 0) or 0))
items.sort(key=order)
start = max(0, len(items) // 2 - a.n // 2)
chosen = items[start:start + a.n]
os.makedirs(a.out, exist_ok=True)
slices = []
for i, (f, _) in enumerate(chosen):
    dst = os.path.join(a.out, f"{i:04d}.dcm")
    shutil.copyfile(f, dst)
    ds = pydicom.dcmread(dst, force=True)
    bits = int(ds.BitsAllocated); signed = int(ds.PixelRepresentation) == 1
    raw = np.frombuffer(ds.PixelData, dtype=np.dtype(("<i" if signed else "<u") + str(bits // 8)))
    spp = int(ds.get("SamplesPerPixel", 1))
    if spp > 1:
        raw = raw.reshape(-1, spp)
    sl = float(ds.get("RescaleSlope", 1) or 1); ic = float(ds.get("RescaleIntercept", 0) or 0)
    frames = int(ds.get("NumberOfFrames", 1) or 1)
    # マルチフレームは 1 フレームずつ
    per = raw.size // frames
    for fr in range(frames):
        # RGB（spp>1）は全体の最小・最大（フレーム分割はしない。LUT が効くかの観察用）
        part = raw[fr * per:(fr + 1) * per] if spp == 1 else raw
        lo = float(part.min()) * sl + ic; hi = float(part.max()) * sl + ic
        slices.append({"file": os.path.basename(dst), "frame": fr, "min": lo, "max": hi})
first = pydicom.dcmread(os.path.join(a.out, "0000.dcm"), stop_before_pixels=True, force=True)
print(json.dumps({
    "modality": a.modality, "count": len(chosen), "frames": len(slices),
    "min": min(s["min"] for s in slices), "max": max(s["max"] for s in slices), "slices": slices,
    "props": {
        "photometric": str(first.PhotometricInterpretation), "bitsAllocated": int(first.BitsAllocated), "bitsStored": int(first.BitsStored),
        "signed": int(first.PixelRepresentation), "samplesPerPixel": int(first.get("SamplesPerPixel", 1)),
        "rescaleSlope": float(first.get("RescaleSlope", 1) or 1), "rescaleIntercept": float(first.get("RescaleIntercept", 0) or 0),
        "rows": int(first.Rows), "cols": int(first.Columns), "rescaleType": str(first.get("RescaleType", "")), "units": str(first.get("Units", "")),
    },
}))
