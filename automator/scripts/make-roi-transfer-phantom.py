#!/usr/bin/env python3
"""ROI を別シリーズへ患者座標で写す検査（roiTransferCheck.ts）用の合成データ。患者情報を含まない。UID は毎回新しく作る。

同じ球（患者座標 LPS mm の中心・半径を式で置く）を、視野と格子の違う 3 シリーズに入れる:
  CT   : 128×128 画素・1.0 mm・スライス間隔 2.0 mm・40 枚。FoR = F1
  PET  : 32×32 画素・4.0 mm・スライス間隔 8.0 mm・12 枚・原点をずらす（視野が違う）。FoR = F1（CT と同じ座標系）
  CTX  : CT と同じ格子。FoR = F2（別の座標系。写せないことの負例）
値は球の内側が高い（CT は +900 HU・外は -1000 HU、PET は 8000・外は 0。PET は同じ球の体積平均で滑らかにはしない）。
真値は manifest.json（球の中心・半径・各シリーズの格子）。

使い方: make-roi-transfer-phantom.py <出力フォルダ> <manifest.json>
"""
import json
import os
import sys

import numpy as np
import pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out, manifest_path = sys.argv[1], sys.argv[2]
PID = "RT-PHANTOM"
SPHERE = {"c": [10.0, -6.0, 31.0], "r": 12.0}
# 平面形状 → 3 シリーズの格子。x0,y0,z0 は先頭スライス・先頭画素中心の患者座標。
GRIDS = {
    "CT": dict(n=128, ps=1.0, dz=2.0, nz=40, x0=-50.0, y0=-60.0, z0=0.0, mod="CT", desc="RT-CT", num=1, hi=900.0, lo=-1000.0, inter=-1024, sop="1.2.840.10008.5.1.4.1.1.2"),
    "PET": dict(n=32, ps=4.0, dz=8.0, nz=12, x0=-40.0, y0=-50.0, z0=-4.0, mod="PT", desc="RT-PET", num=2, hi=8000.0, lo=0.0, inter=0, sop="1.2.840.10008.5.1.4.1.1.128"),
    "CTX": dict(n=128, ps=1.0, dz=2.0, nz=40, x0=-50.0, y0=-60.0, z0=0.0, mod="CT", desc="RT-CTX", num=3, hi=900.0, lo=-1000.0, inter=-1024, sop="1.2.840.10008.5.1.4.1.1.2"),
}
study = generate_uid()
fors = {"CT": generate_uid(), "PET": None, "CTX": generate_uid()}
fors["PET"] = fors["CT"]  # 同じ座標系
man = {"patientId": PID, "sphere": SPHERE, "series": {}}
c, r = SPHERE["c"], SPHERE["r"]
for name, g in GRIDS.items():
    d = os.path.join(out, name)
    os.makedirs(d, exist_ok=True)
    series = generate_uid()
    xs = g["x0"] + np.arange(g["n"]) * g["ps"]
    ys = g["y0"] + np.arange(g["n"]) * g["ps"]
    yy, xx = np.meshgrid(ys, xs, indexing="ij")
    for k in range(g["nz"]):
        z = g["z0"] + k * g["dz"]
        inside = (xx - c[0]) ** 2 + (yy - c[1]) ** 2 + (z - c[2]) ** 2 <= r ** 2
        val = np.where(inside, g["hi"], g["lo"])
        pix = np.clip(np.rint(val - g["inter"]), 0, 65535).astype("<u2")
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = g["sop"]
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.ImplementationClassUID = generate_uid()
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = g["sop"]
        ds.SOPInstanceUID = sop
        ds.PatientName = "PHANTOM^TRANSFER"
        ds.PatientID = PID
        ds.StudyInstanceUID = study
        ds.StudyDate = "20261207"
        ds.StudyDescription = "ROI transfer phantom"
        ds.SeriesInstanceUID = series
        ds.SeriesNumber = g["num"]
        ds.SeriesDescription = g["desc"]
        ds.Modality = g["mod"]
        ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
        ds.FrameOfReferenceUID = fors[name]
        ds.InstanceNumber = k + 1
        ds.ImagePositionPatient = [float(g["x0"]), float(g["y0"]), float(z)]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing = [g["ps"], g["ps"]]
        ds.SliceThickness = g["dz"]
        ds.SpacingBetweenSlices = g["dz"]
        ds.Rows = ds.Columns = g["n"]
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleIntercept = g["inter"]
        ds.RescaleSlope = 1
        ds.WindowCenter = (g["hi"] + g["lo"]) / 2
        ds.WindowWidth = (g["hi"] - g["lo"]) * 0.5
        ds.PixelData = pix.tobytes()
        ds.is_little_endian = True
        ds.is_implicit_VR = False
        ds.save_as(os.path.join(d, f"z{k + 1:03d}.dcm"), write_like_original=False)
    man["series"][name] = {k: g[k] for k in ("n", "ps", "dz", "nz", "x0", "y0", "z0", "desc")}
man["series"]["CT"]["for"] = man["series"]["PET"]["for"] = "F1"
man["series"]["CTX"]["for"] = "F2"
with open(manifest_path, "w") as f:
    json.dump(man, f, indent=2)
print("ok", json.dumps(man["sphere"]))
