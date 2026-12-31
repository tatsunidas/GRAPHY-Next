#!/usr/bin/env python3
"""cardiac プラグインの所見の記録と CT の ECV の実機検証（cardiacFindingsEcvCheck.ts）用の合成 CT を作る。
**実行のたびに UID を新しく振る**。患者情報は含まない。

  python3 -I cardiacFindingsEcvGen.py <出力先フォルダ> <truth.json の出力先>

4 シリーズ（256x256・8 枚・0.5 mm・増分 3 mm。体軸断面、LPS）。背景は空気（-1000 HU）。
左の帯（列 20-119・行 20-235）が心筋役、右の帯（列 136-235・同じ行）が血液役で、どのスライスも同じ。

  シリーズ          心筋役 HU  血液役 HU  管電圧  再構成関数  造影
  FX-PRE              40        45       120    KERNEL-A   なし
  FX-POST             90       145       120    KERNEL-A   あり（注入 10:00:00・撮影 10:07:00 = 7.0 分後）
  FX-POST-100KV       90       145       100    KERNEL-A   あり（管電圧が違う）
  FX-POST-NOTAG       90       145       （管電圧・再構成関数の属性なし）

真値（CT 値の差とヘマトクリット 40% から、定義の式 ECV = (1 − Hct) × ΔHU心筋 ÷ ΔHU血液 を直接計算）:
  ΔHU 心筋 = 90 − 40 = 50、ΔHU 血液 = 145 − 45 = 100、ECV = 0.60 × 50 ÷ 100 = 30.0%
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
N, NZ, PS, DZ = 256, 8, 0.5, 3.0
ROWS = (20, 236)
MYO_COLS = (20, 120)
BLOOD_COLS = (136, 236)
PRE = {"myo": 40, "blood": 45}
POST = {"myo": 90, "blood": 145}
HCT_PCT = 40.0
SERIES = [
    {"desc": "FX-PRE", "hu": PRE, "kvp": 120, "kernel": "KERNEL-A", "contrast": False},
    {"desc": "FX-POST", "hu": POST, "kvp": 120, "kernel": "KERNEL-A", "contrast": True},
    {"desc": "FX-POST-100KV", "hu": POST, "kvp": 100, "kernel": "KERNEL-A", "contrast": True},
    {"desc": "FX-POST-NOTAG", "hu": POST, "kvp": None, "kernel": None, "contrast": True},
]


def main(out_dir: str, truth_path: str):
    patient = {"name": "FXECV^PHANTOM", "id": f"FXE{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    series_uids = {}
    for no, s in enumerate(SERIES, start=1):
        out = Path(out_dir) / s["desc"]
        out.mkdir(parents=True, exist_ok=True)
        series_uid = rg.new_uid()
        series_uids[s["desc"]] = series_uid
        for k in range(NZ):
            ds = rg.base_ds(out / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, no, s["desc"], "CT")
            rg.pixel_module(ds, N, N)
            ds.RescaleSlope = 1
            ds.RescaleIntercept = -1024
            ds.RescaleType = "HU"
            ds.PixelSpacing = [PS, PS]
            ds.SliceThickness = DZ
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [-64.0, -64.0, DZ * k]
            ds.InstanceNumber = k + 1
            ds.WindowCenter, ds.WindowWidth = 60, 400
            if s["kvp"] is not None:
                ds.KVP = s["kvp"]
            if s["kernel"] is not None:
                ds.ConvolutionKernel = s["kernel"]
            if s["contrast"]:
                ds.ContrastBolusAgent = "CONTRAST"
                ds.ContrastBolusStartTime = "100000"
                ds.AcquisitionTime = "100700"
            else:
                ds.ContrastBolusAgent = ""
                ds.AcquisitionTime = "095500"
            img = np.full((N, N), 1024 - 1000, dtype="<u2")
            img[ROWS[0]:ROWS[1], MYO_COLS[0]:MYO_COLS[1]] = 1024 + s["hu"]["myo"]
            img[ROWS[0]:ROWS[1], BLOOD_COLS[0]:BLOOD_COLS[1]] = 1024 + s["hu"]["blood"]
            ds.PixelData = img.tobytes()
            ds.save_as(str(out / f"{k:03d}.dcm"), enforce_file_format=True)
    d_myo = POST["myo"] - PRE["myo"]
    d_blood = POST["blood"] - PRE["blood"]
    truth = {
        "patientId": patient["id"], "patientName": patient["name"], "studyUid": study_uid, "seriesUids": series_uids,
        "grid": {"size": N, "slices": NZ, "pixelMm": PS, "incrementMm": DZ},
        "regions": {"rows": ROWS, "myoCols": MYO_COLS, "bloodCols": BLOOD_COLS},
        "hu": {"pre": PRE, "post": POST},
        "hematocritPct": HCT_PCT,
        "deltaHu": {"myo": d_myo, "blood": d_blood},
        "ecvPct": (1 - HCT_PCT / 100) * d_myo / d_blood * 100,
        "delayMin": 7.0,
        "fovMm": N * PS,
        "zRangeMm": DZ * (NZ - 1),
    }
    Path(truth_path).write_text(json.dumps(truth, indent=2), encoding="utf-8")
    print(json.dumps({"ecvPct": truth["ecvPct"], "deltaHu": truth["deltaHu"]}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
