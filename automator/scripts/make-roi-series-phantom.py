"""複数シリーズの表の検査用の合成 CT（患者情報は合成の名前だけ）。

対象 A の四角（x, y = 8〜24 mm）と参照 B の四角（x, y = 40〜56 mm）は一様で、値は「基準値 + 位置の番号 k」。
背景は 1 HU。位置の番号 k は患者の z の昇順。

#1  1 mm 画素、z = 0,2,4,6。A = 46+k、B = 10+k。InstanceNumber は z の逆順（ビューアの並びと位置の順を別にする）
#2  #1 と同じ格子。A = 43+k、B = 10+k
#3  2 mm 画素、z = 0.8,2.8,4.8,6.8。A = 40+k、B = 10+k
#4  別の座標系（値は #1 と同じ）
"""
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
study, frame, other_frame = generate_uid(), generate_uid(), generate_uid()
SERIES = [
    (1, "phantom recon A", 46, 1.0, 0.0, frame, True),
    (2, "phantom recon B", 43, 1.0, 0.0, frame, False),
    (3, "phantom recon C", 40, 2.0, 0.8, frame, False),
    (4, "phantom other frame", 46, 1.0, 0.0, other_frame, False),
]
for number, description, a_value, pixel, z0, frame_uid, reverse in SERIES:
    series = generate_uid()
    size = int(64 / pixel)
    for k in range(4):
        d = Dataset()
        d.SOPClassUID, d.SOPInstanceUID = CTImageStorage, generate_uid()
        d.StudyInstanceUID, d.SeriesInstanceUID, d.FrameOfReferenceUID = study, series, frame_uid
        d.PatientName, d.PatientID, d.Modality = "PHANTOM-01", "PHANTOM-01", "CT"
        d.StudyDate = d.SeriesDate = "20261229"
        d.StudyTime = d.SeriesTime = "100000"
        d.SeriesNumber, d.InstanceNumber = number, (4 - k) if reverse else k + 1
        d.SeriesDescription = description
        d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        # 画素の中心の位置（画素の左上隅が 0 mm になるようにする）
        d.ImagePositionPatient = [pixel / 2, pixel / 2, z0 + k * 2.0]
        d.PixelSpacing, d.SliceThickness = [pixel, pixel], 2.0
        d.Rows = d.Columns = size
        d.SamplesPerPixel, d.PhotometricInterpretation = 1, "MONOCHROME2"
        d.BitsAllocated, d.BitsStored, d.HighBit, d.PixelRepresentation = 16, 16, 15, 1
        d.RescaleIntercept, d.RescaleSlope, d.RescaleType = 0, 1, "HU"
        d.WindowCenter, d.WindowWidth = 30, 80
        image = np.full((size, size), 1, np.int16)
        for value, lo in ((a_value + k, 8), (10 + k, 40)):
            i = int(lo / pixel)
            j = int((lo + 16) / pixel)
            image[i:j, i:j] = value
        d.PixelData = image.tobytes()
        d.file_meta = FileMetaDataset()
        d.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        d.file_meta.MediaStorageSOPClassUID = d.SOPClassUID
        d.file_meta.MediaStorageSOPInstanceUID = d.SOPInstanceUID
        d.save_as(out / f"s{number}_{k}.dcm", enforce_file_format=True)
