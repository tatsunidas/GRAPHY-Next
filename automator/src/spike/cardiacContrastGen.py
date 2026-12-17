#!/usr/bin/env python3
"""cardiac プラグインの造影判定（cardiacContrastCheck.ts）用の合成 CT を作る。**実行のたびに UID を新しく振る**。

  python3 -I cardiacContrastGen.py <出力先フォルダ> <manifest.json の出力先>

シリーズ（64x64・5 枚の CT）。造影ボーラス系の属性だけが違う:
  CC-EMPTY    ContrastBolusAgent (0018,0010) が存在し、値は空（装置が「造影剤なし」と明示。期待: 記載なし＝非造影として扱う）
  CC-AGENT    ContrastBolusAgent = IOPAMIDOL・ContrastBolusVolume = 80（期待: 造影剤の記載あり）
  CC-ABSENT   造影ボーラス系の属性が 1 つも無い（期待: 属性に記載がない＝判断できない＝宣言を求める）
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
N, NZ = 64, 5


def main(out_dir: str, manifest_path: str):
    out = Path(out_dir)
    patient = {"name": "CCTEST^CONTRAST", "id": f"CC{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    series = {}
    for no, desc in enumerate(["CC-EMPTY", "CC-AGENT", "CC-ABSENT"], start=1):
        uid = rg.new_uid()
        d = out / desc
        d.mkdir(parents=True, exist_ok=True)
        for k in range(NZ):
            ds = rg.base_ds(d / f"{k:03d}.dcm", CT, patient, study_uid, uid, no, desc, "CT")
            rg.pixel_module(ds, N, N)
            ds.RescaleSlope = 1
            ds.RescaleIntercept = -1024
            ds.RescaleType = "HU"
            ds.PixelSpacing = [0.5, 0.5]
            ds.SliceThickness = 3.0
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [0.0, 0.0, 3.0 * k]
            ds.InstanceNumber = k + 1
            ds.WindowCenter, ds.WindowWidth = 40, 400
            if desc == "CC-EMPTY":
                ds.ContrastBolusAgent = ""
            elif desc == "CC-AGENT":
                ds.ContrastBolusAgent = "IOPAMIDOL"
                ds.ContrastBolusVolume = "80"
            img = np.full((N, N), 1024 + 40, dtype="<u2")
            img[20:30, 20:30] = 1024 + 400
            ds.PixelData = img.tobytes()
            ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)
        series[desc] = uid
    Path(manifest_path).write_text(json.dumps({"patientId": patient["id"], "studyUid": study_uid, "series": series}, indent=2), encoding="utf-8")
    print(json.dumps({"series": list(series), "patientId": patient["id"]}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
