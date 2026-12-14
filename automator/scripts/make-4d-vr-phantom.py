#!/usr/bin/env python3
"""3D ビューアの時相の切替の検査用ファントム（DICOM）。患者情報を含まない。

1 シリーズに 4 時相（TemporalPositionIdentifier 1..4）× 24 スライス × 64×64。画素間隔 2×2 mm・スライス間隔 3 mm。
時相 t の画素: 背景 0、中心の球（半径 R_t mm）の内側は値 200+100*t。球の半径は時相ごとに違う（8, 11, 14, 17 mm）ので、
値と体積（ボクセル数）の両方で、どの時相が表示されているかを一意に読める。
  full/   全時相が同じ格子（シリーズ番号 1）
  grid/   full と同じだが、時相 2（t=2）の画像だけ z を +1 mm ずらした（シリーズ番号 2）。格子が違う時相の負例。
出力: <出力フォルダ>/full, <出力フォルダ>/grid, <出力フォルダ>/expected.json（時相ごとの値と球のボクセル数。式は本ファイルの counts だけ）
使い方: python3 make-4d-vr-phantom.py <出力フォルダ> [--nx 256 --nz 120]（大きさを変えるのは速度の測定用）
"""
import argparse
import json
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

NX = NY = 64  # --nx で上書き（速度の測定用）
NZ = 24  # --nz で上書き
NT = 4
PS, ST = 2.0, 3.0
RADII = [8.0, 11.0, 14.0, 17.0]


def volume(t):
    center = ((NX - 1) / 2.0, (NY - 1) / 2.0, (NZ - 1) / 2.0)
    k, j, i = np.meshgrid(np.arange(NZ), np.arange(NY), np.arange(NX), indexing="ij")
    d2 = ((i - center[0]) * PS) ** 2 + ((j - center[1]) * PS) ** 2 + ((k - center[2]) * ST) ** 2
    v = np.zeros((NZ, NY, NX), dtype="<u2")
    v[d2 <= RADII[t] ** 2] = 200 + 100 * t
    return v


def write(d, study_uid, for_uid, series_uid, no, desc, t, z, pix, zshift):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = sop
    ds.PatientName = "PHANTOM^FOURDVR"
    ds.PatientID = "PH-FOURDVR"
    ds.StudyInstanceUID = study_uid
    ds.StudyDate = "20261214"
    ds.StudyDescription = "4d vr phase"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = no
    ds.SeriesDescription = desc
    ds.Modality = "MR"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "OTHER"]
    ds.FrameOfReferenceUID = for_uid
    ds.AcquisitionNumber = 1
    ds.TemporalPositionIdentifier = t + 1
    ds.NumberOfTemporalPositions = NT
    ds.InstanceNumber = t * 100 + z + 1
    ds.Rows, ds.Columns = NY, NX
    ds.PixelSpacing = [PS, PS]
    ds.SliceThickness = ST
    ds.SpacingBetweenSlices = ST
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0.0, 0.0, z * ST + zshift]
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.RescaleIntercept = 0
    ds.RescaleSlope = 1
    ds.WindowCenter = 400
    ds.WindowWidth = 800
    ds.PixelData = pix.tobytes()
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, f"t{t}z{z:02d}.dcm"), enforce_file_format=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--nx", type=int)
    ap.add_argument("--nz", type=int)
    a = ap.parse_args()
    global NX, NY, NZ
    if a.nx:
        NX = NY = a.nx
    if a.nz:
        NZ = a.nz
    study, for_uid = generate_uid(), generate_uid()
    vols = [volume(t) for t in range(NT)]
    for name, no, shifted in (("full", 1, None), ("grid", 2, 2)):
        uid = generate_uid()
        for t in range(NT):
            for z in range(NZ):
                write(os.path.join(a.out, name), study, for_uid, uid, no, f"4D VR {name}", t, z, vols[t][z], 1.0 if t == shifted else 0.0)
    exp = {"nx": NX, "ny": NY, "nz": NZ, "phases": [{"t": t, "value": 200 + 100 * t, "count": int((vols[t] > 0).sum())} for t in range(NT)]}
    with open(os.path.join(a.out, "expected.json"), "w") as f:
        json.dump(exp, f)
    print("ok", a.out, exp["phases"])


if __name__ == "__main__":
    main()
