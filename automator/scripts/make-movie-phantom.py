#!/usr/bin/env python3
"""動画（MP4）の書き出しの検査用ファントム（DICOM）。患者情報を含まない。

1 シリーズ・CT・横 64 × 縦 48。背景はスライスごとに一様な値 100 × (z + 1)（z は 0 始まり）で、コマの中身からスライス番号を逆算できる。
向きが分かるように、左上に明るい箱（値 2000、行 4〜15・列 4〜19）、右上に暗い箱（値 0、行 4〜11・列 52〜59）を置く（上下・左右とも非対称）。
画像の中心には L 字（値 1200）を置く（拡大して中心だけを切り出したコマの位置を、一意に決めるため）。
窓は中心 1000・幅 2000。
  stack/   12 枚（--nz で変える）
  single/  1 枚だけのシリーズ（別の検査）
  long/    --long N を付けたときだけ。N 枚のシリーズ（別の検査。中止の確認用）
--phases を付けると、時相の検査用も作る（MR。背景は 100 × (番号 + 1) で、番号 = 6 × 時相 + スライス。時相とスライスの両方を逆算できる）:
  fourd/       1 シリーズ（#11）に 3 時相 × 6 スライス（TemporalPositionIdentifier）。InstanceNumber は 番号 + 1
  fourd-hole/  fourd と同じ画素で、(時相 2, スライス 3) の 1 枚が無いシリーズ（#12。別の検査）
  phases/      同じ格子の 3 シリーズ（#21・#22・#23、各 6 スライス。時間方向の連結用）。画素の「時相」はシリーズ番号の順（#21 = 0）だが、
               取得時刻の順は #22 → #23 → #21。同じ検査に、上下に連結できる 2 シリーズ（#31 = スライス 0〜5、#32 = 6〜11）も入れる
使い方: python3 make-movie-phantom.py <出力フォルダ> [--nz N] [--long N] [--phases]
"""
import argparse
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

ROWS, COLS, ST = 48, 64, 5.0


NPZ = 6  # 時相の検査用のスライス数


def pixels(z):
    a = np.full((ROWS, COLS), 100 * (z + 1), dtype="<u2")
    a[4:16, 4:20] = 2000
    a[4:12, 52:60] = 0
    a[22:24, 30:38] = 1200
    a[22:30, 30:32] = 1200
    return a


def write(d, study_uid, for_uid, series_uid, no, desc, z, pid, code=None, mr=False, phase=None, n_phases=None, acq_time=None, name=None):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4" if mr else "1.2.840.10008.5.1.4.1.1.2"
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
    ds.Modality = "MR" if mr else "CT"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "OTHER" if mr else "AXIAL"]
    ds.FrameOfReferenceUID = for_uid
    ds.InstanceNumber = (z if code is None else code) + 1
    if phase is not None:
        ds.AcquisitionNumber = 1
        ds.TemporalPositionIdentifier = phase + 1
        ds.NumberOfTemporalPositions = n_phases
    if acq_time:
        ds.AcquisitionDate = ds.SeriesDate = "20261224"
        ds.AcquisitionTime = ds.SeriesTime = acq_time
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
    ds.PixelData = pixels(z if code is None else code).tobytes()
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, name or f"z{z:04d}.dcm"), enforce_file_format=True)


def phase_sets(out):
    for folder, no, hole in (("fourd", 11, None), ("fourd-hole", 12, (1, 2))):
        study, for_uid, series = generate_uid(), generate_uid(), generate_uid()
        for t in range(3):
            for z in range(NPZ):
                if (t, z) == hole:
                    continue
                write(os.path.join(out, folder), study, for_uid, series, no, "movie " + folder, z, "MOVIE4D", code=NPZ * t + z, mr=True,
                      phase=t, n_phases=3, name=f"t{t}z{z}.dcm")
    study, for_uid = generate_uid(), generate_uid()
    for k, (no, acq) in enumerate(((21, "100200"), (22, "100000"), (23, "100100"))):
        series = generate_uid()
        for z in range(NPZ):
            write(os.path.join(out, "phases"), study, for_uid, series, no, f"movie phase{no}", z, "MOVIEPH", code=NPZ * k + z, mr=True,
                  acq_time=acq, name=f"s{no}z{z}.dcm")
    for no, z0 in ((31, 0), (32, NPZ)):
        series = generate_uid()
        for z in range(z0, z0 + NPZ):
            write(os.path.join(out, "phases"), study, for_uid, series, no, f"movie join{no}", z, "MOVIEPH", code=z, mr=True,
                  acq_time="110000", name=f"s{no}z{z}.dcm")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--nz", type=int, default=12)
    ap.add_argument("--long", type=int, default=0)
    ap.add_argument("--phases", action="store_true")
    a = ap.parse_args()
    study, for_uid, series = generate_uid(), generate_uid(), generate_uid()
    for z in range(a.nz):
        write(os.path.join(a.out, "stack"), study, for_uid, series, 3, "movie stack", z, "MOVIE")
    write(os.path.join(a.out, "single"), generate_uid(), generate_uid(), generate_uid(), 4, "movie single", 0, "MOVIEONE")
    if a.long:
        study, for_uid, series = generate_uid(), generate_uid(), generate_uid()
        for z in range(a.long):
            write(os.path.join(a.out, "long"), study, for_uid, series, 5, "movie long", z, "MOVIELONG")
    if a.phases:
        phase_sets(a.out)
    print("ok", a.out)


if __name__ == "__main__":
    main()
