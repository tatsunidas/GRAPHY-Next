#!/usr/bin/env python3
"""目印の検査用 CT。空気の中に球 1 個（患者座標 LPS mm）。厚いスライス（3 mm）。実行のたびに UID を新しく振る。

  python3 -I refPointGen.py <出力先フォルダ> <manifest.json の出力先>
"""
import json
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out, manifest = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
N, PS, NZ, DZ = 80, 0.8, 24, 3.0
x0 = y0 = -31.6
center, radius = np.array([1.3, -2.2, 34.7]), 20.0
study, series, frame = generate_uid(), generate_uid(), generate_uid()
xs = x0 + PS * np.arange(N)
ys = y0 + PS * np.arange(N)
for k in range(NZ):
    z = DZ * k
    X, Y = np.meshgrid(xs, ys)
    inside = (X - center[0]) ** 2 + (Y - center[1]) ** 2 + (z - center[2]) ** 2 <= radius**2
    raw = np.where(inside, 900 + 1024, 24).astype("<u2")
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(str(out / f"{k:03d}.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SOPClassUID, ds.SOPInstanceUID = meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID = "REF^POINT", "RP" + study[-8:]
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.Modality, ds.StudyDate, ds.SeriesNumber, ds.SeriesDescription, ds.InstanceNumber = "CT", "20260101", 1, "RP-AX", k + 1
    ds.Rows = ds.Columns = N
    ds.PixelSpacing, ds.SliceThickness = [PS, PS], DZ
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [x0, y0, z]
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
    ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
    ds.WindowCenter, ds.WindowWidth = 40, 400
    ds.PixelData = raw.tobytes()
    ds.save_as(str(out / f"{k:03d}.dcm"), enforce_file_format=True)
manifest.write_text(json.dumps({"spheres": [{"c": center.tolist(), "r": radius}], "grid": {"dz": DZ, "nz": NZ}}))
