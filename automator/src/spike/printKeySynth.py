"""printKeyCheck.ts 用の合成データ（患者情報は合成の値だけ。UID は毎回新規）。

- a/: CT 2 枚（320×240。窓 40/400）と、多フレーム XA 1 つ（256×256・8 フレーム。フレーム k は明るい四角が左から k 番目）、
      窓の指定が無い MONOCHROME1 の CR（幅 180×高さ 200・画素間隔は縦 2: 横 1）、カラーの US（160×120）、
      Bq/mL の PT 2 つ（傾きは小数。窓の指定あり＝128×96、なし＝96×128）
- b/: 別の検査の CT 1 枚（キー画像を入れる。a の印刷に混ざらないことを見る）
- c/: キー画像の無い検査の CT 1 枚
使い方: python3 -I printKeySynth.py <出力ディレクトリ>
"""
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

CT = "1.2.840.10008.5.1.4.1.1.2"
XA = "1.2.840.10008.5.1.4.1.1.12.1"
CR = "1.2.840.10008.5.1.4.1.1.1"
US = "1.2.840.10008.5.1.4.1.1.6.1"
PT = "1.2.840.10008.5.1.4.1.1.128"


def base(sop_class, patient, study, series, number, instance, description):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID, ds.SOPInstanceUID = sop_class, meta.MediaStorageSOPInstanceUID
    ds.PatientID, ds.PatientName = patient, f"{patient}^SYNTH"
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
    ds.StudyDate, ds.StudyTime = "20260101", "090000"
    ds.SeriesDescription = description
    ds.SeriesNumber, ds.InstanceNumber = number, instance
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    return ds


def ct(path, patient, study, series, instance):
    ds = base(CT, patient, study, series, 1, instance, "synthetic ct")
    rows, cols = 240, 320
    yy, xx = np.mgrid[0:rows, 0:cols]
    hu = -150 + xx + (instance - 1) * 40 * ((yy // 40) % 2)
    hu[100:140, 140:180] = 40  # 窓の中心の値（既定の窓なら中間の灰色になる）
    ds.Modality = "CT"
    ds.FrameOfReferenceUID = study
    ds.ImagePositionPatient = [0, 0, instance * 3.0]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing, ds.SliceThickness = [1.0, 1.0], 3.0
    ds.Rows, ds.Columns = rows, cols
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit, ds.PixelRepresentation = 15, 1
    ds.RescaleIntercept, ds.RescaleSlope = -1024, 1
    ds.WindowCenter, ds.WindowWidth = 40, 400
    ds.PixelData = (hu + 1024).astype(np.int16).tobytes()
    ds.save_as(path, enforce_file_format=True)


def xa(path, patient, study, series):
    ds = base(XA, patient, study, series, 2, 1, "synthetic xa")
    n, size = 8, 256
    frames = np.full((n, size, size), 60, np.uint8)
    frames[:, 0, :] = frames[:, -1, :] = frames[:, :, 0] = frames[:, :, -1] = 150  # 縁の 1 画素（切れないことを見る）
    for k in range(n):
        frames[k, 100:156, 8 + k * 30:32 + k * 30] = 230
    ds.Modality = "XA"
    ds.NumberOfFrames = n
    ds.FrameTime = 100
    ds.Rows, ds.Columns = size, size
    ds.BitsAllocated = ds.BitsStored = 8
    ds.HighBit, ds.PixelRepresentation = 7, 0
    ds.WindowCenter, ds.WindowWidth = 128, 256
    ds.PixelData = frames.tobytes()
    ds.save_as(path, enforce_file_format=True)


def cr(path, patient, study, series):
    ds = base(CR, patient, study, series, 3, 1, "synthetic cr")
    rows, cols = 200, 180
    ds.Modality = "CR"
    ds.PhotometricInterpretation = "MONOCHROME1"
    ds.PixelSpacing = [2.0, 1.0]
    ds.Rows, ds.Columns = rows, cols
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 12, 11, 0
    ds.PixelData = np.tile(np.arange(cols, dtype=np.uint16) * 20, (rows, 1)).tobytes()
    ds.save_as(path, enforce_file_format=True)


def us(path, patient, study, series):
    ds = base(US, patient, study, series, 4, 1, "synthetic us")
    rows, cols = 120, 160
    rgb = np.zeros((rows, cols, 3), np.uint8)
    rgb[:, :53, 0] = rgb[:, 53:106, 1] = rgb[:, 106:, 2] = 200
    ds.Modality = "US"
    ds.SamplesPerPixel, ds.PhotometricInterpretation, ds.PlanarConfiguration = 3, "RGB", 0
    ds.Rows, ds.Columns = rows, cols
    ds.BitsAllocated = ds.BitsStored = 8
    ds.HighBit, ds.PixelRepresentation = 7, 0
    ds.PixelData = rgb.tobytes()
    ds.save_as(path, enforce_file_format=True)


def pt(path, patient, study, series, instance, rows, cols, windowed):
    ds = base(PT, patient, study, series, 5, instance, "synthetic pt")
    ds.Modality = "PT"
    ds.Units = "BQML"
    ds.FrameOfReferenceUID = study
    ds.ImagePositionPatient = [0, 0, instance * 3.0]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing, ds.SliceThickness = [2.0, 2.0], 3.0
    ds.Rows, ds.Columns = rows, cols
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit, ds.PixelRepresentation = 15, 1
    ds.RescaleIntercept, ds.RescaleSlope = 0, "2.5"
    if windowed:
        ds.WindowCenter, ds.WindowWidth = 10000, 20000
    ds.PixelData = np.tile(np.arange(cols, dtype=np.int16) * (8000 // cols), (rows, 1)).tobytes()
    ds.save_as(path, enforce_file_format=True)


def main(out):
    for d in ("a", "b", "c"):
        os.makedirs(os.path.join(out, d), exist_ok=True)
    study, series = generate_uid(), generate_uid()
    for i in (1, 2):
        ct(os.path.join(out, "a", f"ct{i}.dcm"), "KEYA", study, series, i)
    xa(os.path.join(out, "a", "xa.dcm"), "KEYA", study, generate_uid())
    cr(os.path.join(out, "a", "cr.dcm"), "KEYA", study, generate_uid())
    us(os.path.join(out, "a", "us.dcm"), "KEYA", study, generate_uid())
    pt_series = generate_uid()
    pt(os.path.join(out, "a", "pt1.dcm"), "KEYA", study, pt_series, 1, 96, 128, True)
    pt(os.path.join(out, "a", "pt2.dcm"), "KEYA", study, pt_series, 2, 128, 96, False)
    for name, patient in (("b", "KEYB"), ("c", "KEYC")):
        ct(os.path.join(out, name, "ct.dcm"), patient, generate_uid(), generate_uid(), 1)


if __name__ == "__main__":
    main(sys.argv[1])
