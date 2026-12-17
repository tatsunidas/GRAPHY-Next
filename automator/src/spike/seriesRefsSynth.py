#!/usr/bin/env python3
"""seriesRefsCheck.ts 用の合成 CT（1 患者・1 スタディ・1 シリーズ・16x16x8）。実行のたびに UID を新しく振る。
使い方: python3 -I seriesRefsSynth.py <出力フォルダ> <manifest.json>"""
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
N, NZ = 16, 8


def main(out_dir: str, manifest: str):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "SERIESREFS^TEST", "id": f"SR{int(time.time())}", "for": rg.new_uid()}
    study, series = rg.new_uid(), rg.new_uid()
    sops = []
    for k in range(NZ):
        ds = rg.base_ds(out / f"{k:02d}.dcm", CT, patient, study, series, 1, "SRC", "CT")
        rg.pixel_module(ds, N, N)
        ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 1.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0.0, 0.0, float(k)]
        ds.InstanceNumber = k + 1
        ds.PixelData = np.full((N, N), 1000 + k, dtype="<u2").tobytes()
        ds.save_as(str(out / f"{k:02d}.dcm"), enforce_file_format=True)
        sops.append(str(ds.SOPInstanceUID))
    Path(manifest).write_text(json.dumps({"patientId": patient["id"], "studyUid": study, "seriesUid": series, "sops": sops}), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
