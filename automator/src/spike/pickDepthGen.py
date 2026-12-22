#!/usr/bin/env python3
"""3D の拾い方の検査用 CT。空気の中に、薄い組織（60 HU）の球殻と芯（900 HU）。実行のたびに UID を新しく振る。

  python3 -I pickDepthGen.py <出力先フォルダ>

中心 (0,0,32)・外半径 22 mm・芯の半径 12 mm（患者 LPS mm）。
"""
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
N, PS, NZ, DZ = 80, 0.8, 65, 1.0
x0 = -31.6
study, series, frame = generate_uid(), generate_uid(), generate_uid()
xs = x0 + PS * np.arange(N)
X, Y = np.meshgrid(xs, xs)
for k in range(NZ):
    r = np.sqrt(X**2 + Y**2 + (DZ * k - 32.0) ** 2)
    hu = np.where(r <= 12, 900, np.where(r <= 22, 60, -1000))
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(str(out / f"{k:03d}.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SOPClassUID, ds.SOPInstanceUID = meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID = "PICK^DEPTH", "PD" + study[-8:]
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.Modality, ds.StudyDate, ds.SeriesNumber, ds.SeriesDescription, ds.InstanceNumber = "CT", "20260101", 1, "PD-AX", k + 1
    ds.Rows = ds.Columns = N
    ds.PixelSpacing, ds.SliceThickness = [PS, PS], DZ
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [x0, x0, DZ * k]
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
    ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
    ds.WindowCenter, ds.WindowWidth = 40, 400
    ds.PixelData = (hu + 1024).astype("<u2").tobytes()
    ds.save_as(str(out / f"{k:03d}.dcm"), enforce_file_format=True)
