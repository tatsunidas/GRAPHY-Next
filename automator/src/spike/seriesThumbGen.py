#!/usr/bin/env python3
"""左パネルのサムネイル（seriesThumbCheck.ts）の検査用 DICOM を作る。**実行のたびに UID を新しく振る**。

  python3 -I seriesThumbGen.py <出力先フォルダ> <manifest.json の出力先>

シリーズ（SeriesDescription・SeriesNumber）:
  TH-A / TH-B / TH-C  1〜3  64×64・16 枚。白い正方形（HU 900）が、スライス k で x 中心 = X0 + STEP*k と動く。
                            y 中心はシリーズごとに違う（A=14, B=32, C=50）。**中央のスライスは k=8**（x=31）。
                            端や隣の k=7・9 を描くと x が 3 画素ずれる＝切り上げ/切り下げ・入れ替えが画像で分かる。
  TH-SR               4  構造化レポート（画素なし）。
  TH-F01〜TH-F30      5〜34  16×16・3 枚の小さいシリーズ。左パネルの下に並べ、画面外の行が読まれないことの検査に使う。
正解は生成時の定数（manifest に書く）。画像から測る側（スパイク）はこれを使うだけで、アプリの計算は使わない。
"""
import importlib.util
import json
import sys
import time
from pathlib import Path

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset  # noqa: F401

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("reformatGen", HERE / "reformatGen.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

CT = "1.2.840.10008.5.1.4.1.1.2"
SR = "1.2.840.10008.5.1.4.1.1.88.11"
N = 64
NZ = 16
X0, STEP, HALF = 7, 3, 5
YC = {"TH-A": 14, "TH-B": 32, "TH-C": 50}


def write_series(out, patient, study_uid, number, desc, imgs):
    series_uid = rg.new_uid()
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    rows, cols = imgs[0].shape
    for k, img in enumerate(imgs):
        ds = rg.base_ds(d / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, number, desc, "CT")
        rg.pixel_module(ds, rows, cols)
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 1.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0.0, 0.0, float(k)]
        ds.InstanceNumber = k + 1
        ds.WindowCenter = 40
        ds.WindowWidth = 400
        ds.PixelData = (img + 1024).clip(0, 65535).astype("<u2").tobytes()
        ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)
    return series_uid


def square(yc, xc):
    img = np.zeros((N, N), dtype=np.float64)
    img[yc - HALF:yc + HALF, xc - HALF:xc + HALF] = 900.0
    return img


def main(out_dir: str, manifest_path: str):
    out = Path(out_dir)
    patient = {"name": "THTEST^SERIES", "id": f"TH{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    series = {}
    n = 0
    for no, desc in enumerate(["TH-A", "TH-B", "TH-C"], start=1):
        imgs = [square(YC[desc], X0 + STEP * k) for k in range(NZ)]
        series[desc] = write_series(out, patient, study_uid, no, desc, imgs)
    # SR（画素なし）
    sr_uid = rg.new_uid()
    d = out / "TH-SR"
    d.mkdir(parents=True, exist_ok=True)
    ds = rg.base_ds(d / "000.dcm", SR, patient, study_uid, sr_uid, 4, "TH-SR", "SR")
    ds.InstanceNumber = 1
    ds.ValueType = "CONTAINER"
    ds.ContinuityOfContent = "SEPARATE"
    ds.CompletionFlag = "COMPLETE"
    ds.VerificationFlag = "UNVERIFIED"
    ds.ContentDate = "20260101"
    ds.ContentTime = "090000"
    ds.save_as(str(d / "000.dcm"), enforce_file_format=True)
    series["TH-SR"] = sr_uid
    for i in range(1, 31):
        desc = f"TH-F{i:02d}"
        imgs = [np.full((16, 16), 0.0) for _ in range(3)]
        series[desc] = write_series(out, patient, study_uid, 4 + i, desc, imgs)
    mid = NZ // 2
    manifest = {
        "patientId": patient["id"], "studyUid": study_uid, "series": series,
        "size": N, "nz": NZ, "mid": mid, "half": HALF, "x0": X0, "step": STEP, "yc": YC,
        # 中央スライス（k = nz//2）の正方形の中心（画素）。画素 i の範囲 [xc-HALF, xc+HALF) の重心 = xc - 0.5 + 0.5 = xc（辺の座標）
        "expect": {k: {"x": X0 + STEP * mid, "y": v} for k, v in YC.items()},
    }
    Path(manifest_path).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"series": list(series), "patientId": patient["id"]}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
