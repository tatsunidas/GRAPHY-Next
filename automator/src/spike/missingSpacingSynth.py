#!/usr/bin/env python3
"""画素の間隔の無いシリーズの検査用 DICOM を作る（missingSpacingCheck.ts から使う）。

A: CT 風の 20 枚（IPP/IOP あり・PixelSpacing なし）。横 160 画素×縦 64 画素で、明るい四角は横 80×縦 20 画素
   （正しい間隔 横 0.5・縦 2.0 mm なら 40×40 mm の正方形。1 mm を当てると 4:1 につぶれる）。
B: A と同じで PixelSpacing [2.0, 0.5] あり（対照）。
C: IPP/IOP の無い 5 枚。
D: 動画の SOP クラスと H.264 の転送構文（中身は再生できないダミー）。
E: A と同じ形の 2 本目（位置合わせ・別画面の検査で、保存の無いシリーズとして使う）。
"""
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
study = generate_uid()
CT = "1.2.840.10008.5.1.4.1.1.2"


def base(sop_class, series_uid, number, desc, syntax=ExplicitVRLittleEndian):
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.TransferSyntaxUID = syntax
    ds.file_meta.MediaStorageSOPClassUID = sop_class
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    ds.PatientName = "SPACING^TEST"
    ds.PatientID = "SPACING"
    ds.StudyInstanceUID = study
    ds.StudyDate = "20270101"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = number
    ds.SeriesDescription = desc
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    return ds


def pixels(ds, arr):
    ds.Rows, ds.Columns = arr.shape
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 1
    ds.PixelData = arr.astype(np.int16).tobytes()


def ct(number, desc, count, spacing, positions):
    series = generate_uid()
    frame = generate_uid()
    d = out / desc
    d.mkdir(exist_ok=True)
    for k in range(count):
        ds = base(CT, series, number, desc)
        ds.Modality = "CT"
        ds.InstanceNumber = k + 1
        ds.FrameOfReferenceUID = frame
        if positions:
            ds.ImagePositionPatient = [0, 0, k * 3]
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        if spacing:
            ds.PixelSpacing = spacing
        ds.SliceThickness = 3
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.WindowCenter = 40
        ds.WindowWidth = 400
        a = np.full((64, 160), 24, np.int16)  # -1000
        a[22:42, 40:120] = 1224  # +200
        pixels(ds, a)
        ds.save_as(d / f"{k:03d}.dcm", enforce_file_format=True)


ct(1, "A_nospacing", 20, None, True)
ct(2, "B_spacing", 20, [2.0, 0.5], True)
ct(3, "C_noposition", 5, None, False)
ct(5, "E_nospacing2", 20, None, True)

video = base("1.2.840.10008.5.1.4.1.1.77.1.4.1", generate_uid(), 4, "D_video", "1.2.840.10008.1.2.4.102")
video.Modality = "XC"
video.InstanceNumber = 1
video.SamplesPerPixel = 3
video.PhotometricInterpretation = "YBR_PARTIAL_420"
video.PlanarConfiguration = 0
video.NumberOfFrames = 10
video.FrameTime = 33
video.Rows, video.Columns = 64, 64
video.BitsAllocated = 8
video.BitsStored = 8
video.HighBit = 7
video.PixelRepresentation = 0
video.PixelData = encapsulate([b"\x00" * 64])
(out / "D_video").mkdir(exist_ok=True)
video.save_as(out / "D_video" / "000.dcm", enforce_file_format=True)
