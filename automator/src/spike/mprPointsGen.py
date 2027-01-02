#!/usr/bin/env python3
"""MPR の目印の検査用 CT。ガントリ傾斜 15 度＋途中の 1 枚が欠けた系列（球 2 個、患者座標 LPS mm）と、
同じ患者・同じ検査で座標系（FrameOfReference）が違う系列。実行のたびに UID を新しく振る。

  python3 -I mprPointsGen.py <出力先フォルダ> <manifest.json の出力先>
"""
import json
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out, manifest = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
N, PS, NZ, DZ, TILT, MISSING, K1, RADIUS = 128, 0.7, 40, 2.5, np.radians(15.0), 5, 20, 9.0
x0 = y0 = -44.45
study, patient = generate_uid(), None
patient = "MP" + study[-8:]
# 傾いた画像の面内の点 (i, j) は (x0 + i*PS, y0 + j*PS*cos, DZ*k + j*PS*sin)。面 k は z = DZ*k + (y - y0)*tan。
z_on = lambda y, k: DZ * k + (y - y0) * np.tan(TILT)
s1 = np.array([-15.0, -5.0, z_on(-5.0, K1)])
s2 = np.array([18.0, 4.0, s1[2]])
xs = x0 + PS * np.arange(N)
for name, number, frame, tilt, spheres in (
    ("MP-TILT", 1, generate_uid(), TILT, [s1, s2]),
    ("MP-OTHER", 2, generate_uid(), 0.0, [s1]),
):
    series = generate_uid()
    ys = y0 + PS * np.cos(tilt) * np.arange(N)
    for k in range(NZ):
        if name == "MP-TILT" and k == MISSING:
            continue
        X, Y = np.meshgrid(xs, ys)
        Z = DZ * k + np.meshgrid(xs, PS * np.sin(tilt) * np.arange(N))[1]
        raw = np.full(X.shape, 24, dtype="<u2")
        for c in spheres:
            raw[(X - c[0]) ** 2 + (Y - c[1]) ** 2 + (Z - c[2]) ** 2 <= RADIUS**2] = 900 + 1024
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
        meta.MediaStorageSOPInstanceUID = generate_uid()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = out / f"{name}-{k:03d}.dcm"
        ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SpecificCharacterSet = "ISO_IR 192"
        ds.SOPClassUID, ds.SOPInstanceUID = meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID
        ds.PatientName, ds.PatientID = "MPR^POINT", patient
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
        ds.Modality, ds.StudyDate, ds.SeriesNumber, ds.SeriesDescription, ds.InstanceNumber = "CT", "20260101", number, name, k + 1
        ds.Rows = ds.Columns = N
        ds.PixelSpacing, ds.SliceThickness = [PS, PS], DZ
        ds.ImageOrientationPatient = [1, 0, 0, 0, float(round(np.cos(tilt), 8)), float(round(np.sin(tilt), 8))]
        ds.ImagePositionPatient = [x0, y0, DZ * k]
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
        ds.WindowCenter, ds.WindowWidth = 40, 400
        ds.PixelData = raw.tobytes()
        ds.save_as(str(path), enforce_file_format=True)
manifest.write_text(json.dumps({"s1": s1.tolist(), "s2": s2.tolist(), "ps": PS, "dz": DZ, "tilt": float(TILT)}))
