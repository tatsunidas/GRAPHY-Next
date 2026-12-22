#!/usr/bin/env python3
"""時間方向の連結（複数シリーズ → T 軸）の検査用ファントム（DICOM）。患者情報を含まない。

画素は 1 画像ごとに一様な値 value = 1000*(phase+1) + 100*c + z（z は 0 始まりのスライス番号、c はチャンネル番号）。
どのシリーズのどの画像が表示されているかを、画素値から一意に読める。

出力（<出力フォルダ>/ の下。患者 ID は共通、スタディは 1 つ（左パネルに全シリーズが並ぶ））:
  withc/   b 値あり（b=0,500 の 2 チャンネル）× 3 時相（シリーズ番号 1,2,3）。AcquisitionTime は 番号順ではない（#1=10:02:00, #2=10:00:00, #3=10:01:00）。
           → 取得時刻の順は #2, #3, #1。
  noc/     b 値なしの 3 時相（シリーズ番号 11,12,13、AcquisitionTime 昇順）。
  bad/     withc の #1 と同じ格子から 1 つだけ条件を壊した負例（各 1 シリーズ）:
           for（FrameOfReferenceUID 違い）／zshift（位置を 0.5 mm ずらす）／nz（スライス 3 枚）／grid（32×32）／
           ccount（b=0,500,1000 の 3 チャンネル）／cvalue（b=0,800）／ckind（b 値でなくエコー番号 1,2）
使い方: python3 make-time-concat-phantom.py <出力フォルダ>
"""
import argparse
import json
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

PATIENT_ID = "PH-TIMECONCAT"
NZ = 4
ST = 5.0


def write(out, study, series_uid, series_no, desc, for_uid, nx, ny, z, c, value, acq_time, b=None, echo=None, zshift=0.0):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = sop
    ds.PatientName = "PHANTOM^TIMECONCAT"
    ds.PatientID = PATIENT_ID
    ds.StudyInstanceUID = study["uid"]
    ds.StudyDate = "20261209"
    ds.StudyDescription = study["desc"]
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = series_no
    ds.SeriesDescription = desc
    ds.Modality = "MR"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "OTHER"]
    ds.FrameOfReferenceUID = for_uid
    ds.AcquisitionDate = "20261209"
    ds.AcquisitionTime = acq_time
    ds.SeriesDate = "20261209"
    ds.SeriesTime = acq_time
    ds.AcquisitionNumber = 1
    ds.InstanceNumber = z * 10 + c + 1
    ds.Rows, ds.Columns = ny, nx
    ds.PixelSpacing = [2.0, 2.0]
    ds.SliceThickness = ST
    ds.SpacingBetweenSlices = ST
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0.0, 0.0, z * ST + zshift]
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
    if b is not None:
        ds.add_new(0x00189087, "FD", float(b))
    if echo is not None:
        ds.EchoNumbers = echo
        ds.EchoTime = 10.0 * echo
    ds.PixelData = np.full((ny, nx), value, dtype="<u2").tobytes()
    d = os.path.join(out, desc.replace(" ", "_"))
    os.makedirs(d, exist_ok=True)
    ds.save_as(os.path.join(d, f"z{z:02d}c{c}.dcm"), enforce_file_format=True)


def series(out, study, for_uid, no, desc, phase, acq_time, bs=None, echoes=None, nz=NZ, nx=64, ny=64, zshift=0.0):
    uid = generate_uid()
    n_c = len(bs) if bs else (len(echoes) if echoes else 1)
    for z in range(nz):
        for c in range(n_c):
            write(out, study, uid, no, desc, for_uid, nx, ny, z, c, 1000 * (phase + 1) + 100 * c + z, acq_time,
                  b=bs[c] if bs else None, echo=echoes[c] if echoes else None, zshift=zshift)
    return {"series": no, "desc": desc, "phase": phase, "nC": n_c, "nZ": nz, "acq": acq_time}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    a = ap.parse_args()
    for_uid = generate_uid()
    truth = {"patientId": PATIENT_ID, "withc": [], "noc": [], "bad": []}

    st = {"uid": generate_uid(), "desc": "time concat with b"}
    for no, phase, t in ((1, 0, "100200"), (2, 1, "100000"), (3, 2, "100100")):
        truth["withc"].append(series(os.path.join(a.out, "withc"), st, for_uid, no, f"TC b phase{no}", phase, t, bs=[0, 500]))

    st2 = st
    for no, phase, t in ((11, 0, "110000"), (12, 1, "110100"), (13, 2, "110200")):
        truth["noc"].append(series(os.path.join(a.out, "noc"), st2, for_uid, no, f"TC n phase{no}", phase, t))

    st3 = st
    bad = os.path.join(a.out, "bad")
    base = dict(phase=0, acq_time="120000")
    truth["bad"] += [
        series(bad, st3, generate_uid(), 21, "BAD for", bs=[0, 500], **base),
        series(bad, st3, for_uid, 22, "BAD zshift", bs=[0, 500], zshift=0.5, **base),
        series(bad, st3, for_uid, 23, "BAD nz", bs=[0, 500], nz=3, **base),
        series(bad, st3, for_uid, 24, "BAD grid", bs=[0, 500], nx=32, ny=32, **base),
        series(bad, st3, for_uid, 25, "BAD ccount", bs=[0, 500, 1000], **base),
        series(bad, st3, for_uid, 26, "BAD cvalue", bs=[0, 800], **base),
        series(bad, st3, for_uid, 27, "BAD ckind", echoes=[1, 2], **base),
    ]
    json.dump(truth, open(os.path.join(a.out, "truth.json"), "w"), indent=1)
    print("ok", a.out)


if __name__ == "__main__":
    main()
