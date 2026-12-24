#!/usr/bin/env python3
"""動画（MP4）の書き出しの検査用ファントム（DICOM）。患者情報を含まない。

1 シリーズ・CT・横 64 × 縦 48。背景はスライスごとに一様な値 100 × (z + 1)（z は 0 始まり）で、コマの中身からスライス番号を逆算できる。
向きが分かるように、左上に明るい箱（値 2000、行 4〜15・列 4〜19）、右上に暗い箱（値 0、行 4〜11・列 52〜59）を置く（上下・左右とも非対称）。
画像の中心には L 字（値 1200）を置く（拡大して中心だけを切り出したコマの位置を、一意に決めるため）。
窓は中心 1000・幅 2000。
  stack/   12 枚（--nz で変える）
  single/  1 枚だけのシリーズ（別の検査）
  long/    --long N を付けたときだけ。N 枚のシリーズ（別の検査。中止の確認用）
使い方: python3 make-movie-phantom.py <出力フォルダ> [--nz N] [--long N]
"""
import argparse
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

ROWS, COLS, ST = 48, 64, 5.0


def pixels(z):
    a = np.full((ROWS, COLS), 100 * (z + 1), dtype="<u2")
    a[4:16, 4:20] = 2000
    a[4:12, 52:60] = 0
    a[22:24, 30:38] = 1200
    a[22:30, 30:32] = 1200
    return a


def write(d, study_uid, for_uid, series_uid, no, desc, z, pid):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = sop
    ds.PatientName = f"PHANTOM^{pid}"
    ds.PatientID = f"PH-{pid}"
    ds.StudyInstanceUID = study_uid
    ds.StudyDate = "20261224"
    ds.StudyDescription = "movie export"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = no
    ds.SeriesDescription = desc
    ds.Modality = "CT"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
    ds.FrameOfReferenceUID = for_uid
    ds.InstanceNumber = z + 1
    ds.Rows, ds.Columns = ROWS, COLS
    ds.PixelSpacing = [2.0, 2.0]
    ds.SliceThickness = ST
    ds.SpacingBetweenSlices = ST
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0.0, 0.0, z * ST]
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.RescaleIntercept = 0
    ds.RescaleSlope = 1
    ds.WindowCenter = 1000
    ds.WindowWidth = 2000
    ds.PixelData = pixels(z).tobytes()
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, f"z{z:04d}.dcm"), enforce_file_format=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--nz", type=int, default=12)
    ap.add_argument("--long", type=int, default=0)
    a = ap.parse_args()
    study, for_uid, series = generate_uid(), generate_uid(), generate_uid()
    for z in range(a.nz):
        write(os.path.join(a.out, "stack"), study, for_uid, series, 3, "movie stack", z, "MOVIE")
    write(os.path.join(a.out, "single"), generate_uid(), generate_uid(), generate_uid(), 4, "movie single", 0, "MOVIEONE")
    if a.long:
        study, for_uid, series = generate_uid(), generate_uid(), generate_uid()
        for z in range(a.long):
            write(os.path.join(a.out, "long"), study, for_uid, series, 5, "movie long", z, "MOVIELONG")
    print("ok", a.out)


if __name__ == "__main__":
    main()
