#!/usr/bin/env python3
"""3D の時相の位置合わせ（位置の情報が違う時相だけ）の検査用ファントム（DICOM）。患者情報を含まない。

どのシリーズも同じ画素（異方な楕円体の殻＋非対称な結節 2 つ。32×32×32・等方 2 mm）。
  sh/  シリーズ 31, 32, 33（取得時刻の昇順）。#32 だけ ImagePositionPatient を x へ +3 mm・y へ -2 mm ずらす（画素は同じ）。
       → 位置の情報どおりに重ねると 3.6 mm ずれる。位置合わせで戻せば真の移動量は (3, -2, 0) mm（大きさ 3.61 mm）。
  al/  シリーズ 41, 42, 43。位置は全部同じ（位置合わせは走らない）。別スタディ。
  un/  シリーズ 51, 52。#52 は画素が無関係な乱数、位置は +3 mm ずらす（位置合わせが採られない負例）。別スタディ。
使い方: python3 make-phase-register-phantom.py <出力フォルダ>
"""
import argparse
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

N = 32
SP = 2.0


def content(seed=None):
    half = (N - 1) / 2 * SP
    ax = np.arange(N) * SP - half
    z, y, x = np.meshgrid(ax, ax, ax, indexing="ij")  # [k, j, i]
    if seed is not None:
        rng = np.random.default_rng(seed)
        return (rng.integers(0, 500, size=(N, N, N)) + 1000).astype("<u2")
    e = (x / 30) ** 2 + (y / 20) ** 2 + (z / 24) ** 2
    v = np.zeros_like(e)
    v[e < 1] = 100
    v[(e > 0.72) & (e < 1)] = 400
    v[np.hypot(np.hypot(x - 12, y - 5), z + 8) < 6] = 250
    v[np.hypot(np.hypot(x + 10, y + 11), z - 9) < 5] = 500
    return (v + 1000).astype("<u2")


def write(out, study_uid, series_uid, no, desc, for_uid, k, arr, acq, shift):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = sop
    ds.PatientName = "PHANTOM^PHASEREG"
    ds.PatientID = "PH-PHASEREG"
    ds.StudyInstanceUID = study_uid
    ds.StudyDate = "20261217"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = no
    ds.SeriesDescription = desc
    ds.Modality = "MR"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "OTHER"]
    ds.FrameOfReferenceUID = for_uid
    ds.AcquisitionDate = "20261217"
    ds.AcquisitionTime = acq
    ds.SeriesDate = "20261217"
    ds.SeriesTime = acq
    ds.AcquisitionNumber = 1
    ds.InstanceNumber = k + 1
    ds.Rows, ds.Columns = N, N
    ds.PixelSpacing = [SP, SP]
    ds.SliceThickness = SP
    ds.SpacingBetweenSlices = SP
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [shift[0], shift[1], k * SP + shift[2]]
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.RescaleIntercept = 0
    ds.RescaleSlope = 1
    ds.WindowCenter = 1200
    ds.WindowWidth = 600
    ds.PixelData = arr[k].tobytes()
    d = os.path.join(out, desc.replace(" ", "_"))
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, f"z{k:02d}.dcm"), enforce_file_format=True)


def series(out, study_uid, for_uid, no, desc, arr, acq, shift=(0.0, 0.0, 0.0)):
    uid = generate_uid()
    for k in range(N):
        write(out, study_uid, uid, no, desc, for_uid, k, arr, acq, shift)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    a = ap.parse_args()
    base = content()
    f1, f2, f3 = generate_uid(), generate_uid(), generate_uid()
    s1, s2, s3 = generate_uid(), generate_uid(), generate_uid()
    for no, t, sh in ((31, "130000", (0, 0, 0)), (32, "130100", (3.0, -2.0, 0)), (33, "130200", (0, 0, 0))):
        series(os.path.join(a.out, "sh"), s1, f1, no, f"PR shifted {no}", base, t, sh)
    for no, t in ((41, "140000"), (42, "140100"), (43, "140200")):
        series(os.path.join(a.out, "al"), s2, f2, no, f"PR aligned {no}", base, t)
    series(os.path.join(a.out, "un"), s3, f3, 51, "PR unrelated 51", base, "150000")
    series(os.path.join(a.out, "un"), s3, f3, 52, "PR unrelated 52", content(seed=7), "150100", (3.0, 0.0, 0))
    print("ok", a.out)


if __name__ == "__main__":
    main()
