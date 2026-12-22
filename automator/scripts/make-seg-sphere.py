"""
T1 の DICOM シリーズに、球の合成腫瘍を DICOM SEG（Segmentation Storage）として書く（検査用。患者情報なし）。

    python make-seg-sphere.py <T1 の DICOM フォルダ> <出力フォルダ> <中心 x,y,z（患者 LPS, mm）> <半径 mm> [名前]

- 球の内側（ボクセルの中心が中心から半径以内）を前景にする。前景のあるスライスだけを SEG に入れる。
- 同じ検査・同じ座標系（元のシリーズを参照）。UID は新規。球の中心・半径・前景のボクセル数は <出力フォルダ>/sphere.json に書く。
- 依存: numpy・pydicom・highdicom（`pip install highdicom`。公開の PyPI パッケージ）。
"""
import glob
import json
import os
import sys

import numpy as np
import pydicom
from highdicom.seg import Segmentation, SegmentationTypeValues, SegmentDescription
from highdicom.seg.enum import SegmentAlgorithmTypeValues
from pydicom.sr.codedict import codes
from pydicom.uid import generate_uid

src, out, center_s, radius_s = sys.argv[1:5]
name = sys.argv[5] if len(sys.argv) > 5 else "Tumor (synthetic sphere)"
center = np.array([float(v) for v in center_s.split(",")])
radius = float(radius_s)
os.makedirs(out, exist_ok=True)

ds = [pydicom.dcmread(f) for f in sorted(glob.glob(os.path.join(src, "*.dcm")))]
iop = np.array(ds[0].ImageOrientationPatient, float)
r, c = iop[:3], iop[3:]
n = np.cross(r, c)
ds.sort(key=lambda d: float(np.dot(np.array(d.ImagePositionPatient, float), n)))
rows, cols = int(ds[0].Rows), int(ds[0].Columns)
sy, sx = (float(v) for v in ds[0].PixelSpacing)
jj, ii = np.meshgrid(np.arange(rows), np.arange(cols), indexing="ij")
mask = np.zeros((len(ds), rows, cols), bool)
for k, d in enumerate(ds):
    ipp = np.array(d.ImagePositionPatient, float)
    p = ipp[None, None, :] + ii[..., None] * sx * r + jj[..., None] * sy * c
    mask[k] = np.linalg.norm(p - center, axis=2) <= radius
voxels = int(mask.sum())
assert voxels > 0, "球が T1 の範囲に入っていない"

seg_desc = SegmentDescription(
    segment_number=1, segment_label=name,
    segmented_property_category=codes.SCT.MorphologicallyAbnormalStructure,
    segmented_property_type=codes.SCT.Neoplasm,
    algorithm_type=SegmentAlgorithmTypeValues.MANUAL,
)
seg = Segmentation(
    source_images=ds, pixel_array=mask, segmentation_type=SegmentationTypeValues.BINARY,
    segment_descriptions=[seg_desc], series_instance_uid=generate_uid(), series_number=9100,
    sop_instance_uid=generate_uid(), instance_number=1, manufacturer="synthetic", manufacturer_model_name="make-seg-sphere",
    software_versions="1", device_serial_number="0", series_description=f"SEG {name}",
)
path = os.path.join(out, "seg.dcm")
seg.save_as(path)
vox_mm3 = sx * sy * float(np.linalg.norm(np.array(ds[1].ImagePositionPatient, float) - np.array(ds[0].ImagePositionPatient, float)))
json.dump({"centerLps": center.tolist(), "radiusMm": radius, "voxels": voxels, "voxelMm3": vox_mm3, "volumeMl": voxels * vox_mm3 / 1000, "analyticVolumeMl": 4 / 3 * np.pi * radius ** 3 / 1000, "frames": int(mask.any(axis=(1, 2)).sum())}, open(os.path.join(out, "sphere.json"), "w"), indent=1)
print("書き出しました:", path, "前景", voxels, "ボクセル")
