#!/usr/bin/env python3
"""lesionDensityCheck.ts 用の合成 CT。3 患者 × 3 回（2026-01-05・03-02・04-27）。実行のたびに患者 ID・UID を新しく振る。
各回とも 256x256・1 mm 画素・背景 0 HU（RescaleSlope 1・Intercept −1024）の中央に、直径 50 mm の円板（一様な HU）を 1 つ置く。
大きさは 3 回とも同じで、円板の HU だけが回ごとに変わる（Choi の濃度の変化を、大きさの変化と切り離して見る）。
  A: 100 → 80 → 70   （濃度 −20%・−30%）
  B: 100 → 90 → 85   （濃度 −10%・ちょうど −15%）
  C: −30 → −45 → −20 （基線の平均が負）
使い方: python3 -I lesionDensitySynth.py <出力フォルダ> <manifest.json>"""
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
N = 256
DATES = ["20260105", "20260302", "20260427"]
PATIENTS = {"A": [100, 80, 70], "B": [100, 90, 85], "C": [-30, -45, -20]}


def main(out_dir: str, manifest: str):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stamp = int(time.time())
    yy, xx = np.mgrid[0:N, 0:N]
    disc = (xx - 128) ** 2 + (yy - 128) ** 2 <= 25**2
    man = {}
    for key, hus in PATIENTS.items():
        pid = f"DEN{stamp}{key}"
        patient = {"name": f"DENSITY^{key}", "id": pid, "for": rg.new_uid()}
        files = []
        for tp, (date, hu) in enumerate(zip(DATES, hus)):
            img = np.zeros((N, N), dtype=np.int32)
            img[disc] = hu
            ds = rg.base_ds(out / f"{key}_TP{tp}.dcm", CT, patient, rg.new_uid(), rg.new_uid(), 1, f"{key} TP{tp}", "CT")
            ds.StudyDate = date
            rg.pixel_module(ds, N, N)
            ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
            ds.PixelSpacing = [1.0, 1.0]
            ds.SliceThickness = 5.0
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [-128.0, -128.0, 0.0]
            ds.InstanceNumber = 1
            ds.PixelData = (img + 1024).astype("<u2").tobytes()
            ds.save_as(str(out / f"{key}_TP{tp}.dcm"), enforce_file_format=True)
            files.append(str(out / f"{key}_TP{tp}.dcm"))
        man[key] = {"patientId": pid, "hu": hus, "dates": DATES, "files": files}
    Path(manifest).write_text(json.dumps(man, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
