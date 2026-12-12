#!/usr/bin/env python3
"""4D ナビゲータの検査用ファントム（DICOM）。患者情報を含まない。

1 シリーズの中に時相（TemporalPositionIdentifier 1..3）× スライス 4 枚。画素は 1 画像ごとに一様な値 1000*(t+1) + z（t・z は 0 始まり）。
  full/   全セルがある 4D（シリーズ番号 1）
  hole/   full と同じだが (t=1, z=2) の 1 枚が無い 4D（シリーズ番号 2）
使い方: python3 make-4d-nav-phantom.py <出力フォルダ> [--nt N --nz N]（大きさを変えるのは速度の測定用。full だけ作る）
"""
import argparse
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

NZ, NT, ST = 4, 3, 5.0  # --nt / --nz で上書き


def write(d, study_uid, for_uid, series_uid, no, desc, t, z):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = sop
    ds.PatientName = "PHANTOM^FOURD"
    ds.PatientID = "PH-FOURD"
    ds.StudyInstanceUID = study_uid
    ds.StudyDate = "20261212"
    ds.StudyDescription = "4d navigator"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = no
    ds.SeriesDescription = desc
    ds.Modality = "MR"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "OTHER"]
    ds.FrameOfReferenceUID = for_uid
    ds.AcquisitionNumber = 1
    ds.TemporalPositionIdentifier = t + 1
    ds.NumberOfTemporalPositions = NT
    ds.InstanceNumber = t * 10 + z + 1
    ds.Rows, ds.Columns = 64, 64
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
    ds.WindowCenter = 2500
    ds.WindowWidth = 5000
    ds.PixelData = np.full((64, 64), 1000 * (t + 1) + z, dtype="<u2").tobytes()
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, f"t{t}z{z}.dcm"), enforce_file_format=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--nt", type=int)
    ap.add_argument("--nz", type=int)
    a = ap.parse_args()
    global NZ, NT
    big = a.nt is not None or a.nz is not None
    NT, NZ = a.nt or NT, a.nz or NZ
    study, for_uid = generate_uid(), generate_uid()
    for name, no, skip in (("full", 1, None),) if big else (("full", 1, None), ("hole", 2, (1, 2))):
        uid = generate_uid()
        for t in range(NT):
            for z in range(NZ):
                if (t, z) != skip:
                    write(os.path.join(a.out, name), study, for_uid, uid, no, f"4D {name}", t, z)
    print("ok", a.out)


if __name__ == "__main__":
    main()
