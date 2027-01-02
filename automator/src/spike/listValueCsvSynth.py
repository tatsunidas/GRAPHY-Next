"""listValueCsvCheck.ts 用の合成 CT（UID は毎回新しい）。

使い方: python3 -I listValueCsvSynth.py <出力ディレクトリ>
  3 枚。一様な背景と中央の四角。中央の値は 1 枚目から 100・200・300 HU。検査日は過去（2020-01-15）。
  患者 ID とシリーズの説明は、表計算ソフトで数式と読まれる文字で始める。位置の x・y・z は負の値。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
N = 128
CT = "1.2.840.10008.5.1.4.1.1.2"
study, series, frame = generate_uid(), generate_uid(), generate_uid()
sops = []
for k, value in enumerate([100, 200, 300]):
    sop = generate_uid()
    sops.append(sop)
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = CT
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    path = os.path.join(out, f"ct{k + 1}.dcm")
    ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = CT
    ds.SOPInstanceUID = sop
    ds.Modality = "CT"
    ds.PatientName = "SYNTH^LISTVALUE"
    ds.PatientID = "=1+1"
    ds.StudyDate = "20200115"
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.SeriesDescription = "@SUM(A1)"
    ds.FrameOfReferenceUID = frame
    ds.InstanceNumber = k + 1
    ds.ImagePositionPatient = [-64, -64, -10 + 5 * k]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1, 1]
    ds.SliceThickness = 5
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.Rows = N
    ds.Columns = N
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 1
    ds.RescaleIntercept = -1024
    ds.RescaleSlope = 1
    ds.RescaleType = "HU"
    ds.WindowCenter = 150
    ds.WindowWidth = 500
    a = np.full((N, N), 1024, np.int16)
    a[N // 4 : N * 3 // 4, N // 4 : N * 3 // 4] = 1024 + value
    ds.PixelData = a.tobytes()
    ds.save_as(path, enforce_file_format=True)
with open(os.path.join(out, "truth.json"), "w", encoding="utf-8") as f:
    json.dump({"study": study, "series": series, "sops": sops}, f)
