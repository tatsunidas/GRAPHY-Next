"""
スライス間隔が不均等な合成 CT（DICOM）を作る。

    python make-uneven-slices-phantom.py <出力フォルダ>

64×64 画素（1 mm）、8 枚、位置 z = 0, 2.5, 5, 7.5, 17.5, 27.5, 30, 32.5 mm。
値 200 HU の直方体（行・列とも 20〜39）を 5〜7 枚目（z = 17.5・27.5・30）に置き、ほかは 0 HU。
"""
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
study, series, frame = generate_uid(), generate_uid(), generate_uid()
for k, z in enumerate([0.0, 2.5, 5.0, 7.5, 17.5, 27.5, 30.0, 32.5]):
    px = np.zeros((64, 64), np.int16)
    if 4 <= k <= 6:
        px[20:40, 20:40] = 200
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = CTImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = CTImageStorage
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID, ds.Modality = "Phantom^Uneven", "UNEVEN-PHANTOM", "CT"
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.StudyDate, ds.SeriesNumber, ds.InstanceNumber = "20260101", 1, k + 1
    ds.SeriesDescription = "UNEVEN SPACING PHANTOM"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
    ds.ImagePositionPatient = [0.0, 0.0, z]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1.0, 1.0]
    ds.SliceThickness = 2.5
    ds.Rows, ds.Columns = 64, 64
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 1
    ds.RescaleSlope, ds.RescaleIntercept = 1, 0
    ds.WindowCenter, ds.WindowWidth = 100, 400
    ds.PixelData = px.tobytes()
    ds.save_as(os.path.join(out, f"{k:03d}.dcm"), enforce_file_format=True)
