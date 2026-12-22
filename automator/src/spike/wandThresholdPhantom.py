#!/usr/bin/env python3
"""ワンドの絶対値しきい値（wandThresholdCheck.ts）用の合成 CT を作る。**実行のたびに UID を新しく振る**。

  python3 -I wandThresholdPhantom.py <出力先フォルダ> <manifest.json の出力先>

48x48x16・保存値は RescaleSlope 2・Intercept −1024（保存値 = (HU + 1024) / 2。生値と HU が大きく違う）。背景 0 HU。
200 HU の直方体（列・行・スライスは添字、終端を含む）。正解は数え上げで manifest に書く。
  A  列 16..27  行 18..29  スライス 4..11   画像の中心（列 24・行 24）とシードのスライス 8 を含む
  橋  列 28..33  行 23..24  スライス 7..8    A と B をつなぐ細い橋
  B  列 34..43  行 20..27  スライス 4..11
  C  列  4..11  行  4..11  スライス 4..11   離れた直方体（どれにもつながらない）
校正前の生値で判定すると、背景（保存値 512）も「100 以上」になって全体が塗られる（負例の検出器）。
"""
import importlib.util
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("reformatGen", HERE / "reformatGen.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

CT = "1.2.840.10008.5.1.4.1.1.2"
N, NZ = 48, 16
BOXES = {
    "A": (16, 27, 18, 29, 4, 11),
    "bridge": (28, 33, 23, 24, 7, 8),
    "B": (34, 43, 20, 27, 4, 11),
    "C": (4, 11, 4, 11, 4, 11),
}


def stored(hu: float) -> int:
    return int((hu + 1024) / 2)


def main(out_dir: str, manifest_path: str):
    out = Path(out_dir)
    patient = {"name": "WANDTH^PHANTOM", "id": f"WT{int(time.time())}", "for": rg.new_uid()}
    study_uid, series_uid = rg.new_uid(), rg.new_uid()
    vol = np.full((NZ, N, N), stored(0), dtype="<u2")
    counts = {}
    for name, (c0, c1, r0, r1, k0, k1) in BOXES.items():
        vol[k0 : k1 + 1, r0 : r1 + 1, c0 : c1 + 1] = stored(200)
        counts[name] = (c1 - c0 + 1) * (r1 - r0 + 1) * (k1 - k0 + 1)
    out.mkdir(parents=True, exist_ok=True)
    for k in range(NZ):
        ds = rg.base_ds(out / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, 1, "WAND-TH", "CT")
        rg.pixel_module(ds, N, N)
        ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 2, -1024, "HU"
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 1.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0.0, 0.0, float(k)]
        ds.InstanceNumber = k + 1
        ds.WindowCenter, ds.WindowWidth = 100, 600
        ds.PixelData = vol[k].tobytes()
        ds.save_as(str(out / f"{k:03d}.dcm"), enforce_file_format=True)
    reach = counts["A"] + counts["bridge"] + counts["B"]
    Path(manifest_path).write_text(json.dumps({
        "patientId": patient["id"], "size": N, "nz": NZ, "counts": counts,
        "connected": reach, "all": N * N * NZ,
    }, indent=2), encoding="utf-8")
    print(json.dumps({"counts": counts, "connected": reach}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
