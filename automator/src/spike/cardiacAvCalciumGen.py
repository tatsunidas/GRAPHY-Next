#!/usr/bin/env python3
"""cardiac プラグインの石灰化スコア（大動脈弁の別枠）の実機検証（cardiacAvCalciumCheck.ts）用の合成 CT を作る。
**実行のたびに UID を新しく振る**。患者情報は含まない。

  python3 -I cardiacAvCalciumGen.py <出力先フォルダ> <truth.json の出力先>

シリーズ AV-CALC（128x128・8 枚・0.5 mm・増分 3 mm・非造影と明示。体軸断面、LPS）。背景 40 HU に 3 つの直方体:
  冠動脈役  4x4 画素・350 HU・スライス 1-3     面積 4 mm2   × 係数 3 × 3 枚 = 36
  弁役     20x20 画素・500 HU・スライス 2-5   面積 100 mm2 × 係数 4 × 4 枚 = 1600
  骨役      6x6 画素・800 HU・スライス 0-7     面積 9 mm2   × 係数 4 × 8 枚 = 288（割り当てない）
真値は形（画素数・画素間隔・枚数）と重みの定義から直接計算して truth.json に書く（プラグインの計算は使わない）。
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
N, NZ, PS, DZ = 128, 8, 0.5, 3.0
BOXES = {
    "coronary": {"x": 30, "y": 30, "size": 4, "hu": 350, "slices": [1, 2, 3]},
    "valve": {"x": 60, "y": 60, "size": 20, "hu": 500, "slices": [2, 3, 4, 5]},
    "bone": {"x": 100, "y": 20, "size": 6, "hu": 800, "slices": list(range(NZ))},
}


def weight(hu: float) -> int:
    return 4 if hu >= 400 else 3 if hu >= 300 else 2 if hu >= 200 else 1


def main(out_dir: str, truth_path: str):
    out = Path(out_dir) / "AV-CALC"
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "AVCALC^PHANTOM", "id": f"AVC{int(time.time())}", "for": rg.new_uid()}
    study_uid, series_uid = rg.new_uid(), rg.new_uid()
    for k in range(NZ):
        ds = rg.base_ds(out / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, 1, "AV-CALC", "CT")
        rg.pixel_module(ds, N, N)
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.RescaleType = "HU"
        ds.PixelSpacing = [PS, PS]
        ds.SliceThickness = DZ
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-32.0, -32.0, DZ * k]
        ds.InstanceNumber = k + 1
        ds.WindowCenter, ds.WindowWidth = 300, 1000
        ds.ContrastBolusAgent = ""  # 装置が「造影剤なし」と明示
        img = np.full((N, N), 1024 + 40, dtype="<u2")
        for b in BOXES.values():
            if k in b["slices"]:
                img[b["y"]:b["y"] + b["size"], b["x"]:b["x"] + b["size"]] = 1024 + b["hu"]
        ds.PixelData = img.tobytes()
        ds.save_as(str(out / f"{k:03d}.dcm"), enforce_file_format=True)
    truth = {"patientId": patient["id"], "patientName": patient["name"], "studyUid": study_uid, "seriesUid": series_uid, "lesions": {}}
    for name, b in BOXES.items():
        area = b["size"] * b["size"] * PS * PS
        truth["lesions"][name] = {
            "agatston": area * weight(b["hu"]) * len(b["slices"]),
            "volumeMm3": area * DZ * len(b["slices"]),
            "peakHu": b["hu"],
        }
    Path(truth_path).write_text(json.dumps(truth, indent=2), encoding="utf-8")
    print(json.dumps({k: v["agatston"] for k, v in truth["lesions"].items()}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
