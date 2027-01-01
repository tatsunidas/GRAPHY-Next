"""断面のマスク表示の検査（mprMaskCheck.ts）用の合成 DICOM。

患者座標で決めた非対称な立体（L 字＝番号 1、直方体＝番号 2）を、軸位・ガントリ傾斜 20 度・間隔の不揃い（2 枚抜け）の
3 通りの CT に焼き込む。画素の値は 0 / 500 / 900 なので、断面の画像の濃さだけでどの番号の場所か分かる。
軸位には、同じ位置の別シリーズも作る。UID は実行のたびに変わる。

使い方: python3 -I mprMaskSynth.py <出力先>  … 例ごとのフォルダを作り、情報を JSON で出す
必要: numpy・pydicom。
"""
import base64
import json
import math
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import generate_uid

SIDE = 128
CT = "1.2.840.10008.5.1.4.1.1.2"
X0, Y0 = -64.0, -64.0


def label_of(x, y, z):
    """患者座標の番号。左右・前後・頭尾のどれを反転しても形が変わる。"""
    bar = (x >= -30) & (x <= -18) & (y >= -30) & (y <= 20) & (z >= -20) & (z <= 20)
    foot = (x >= -30) & (x <= 25) & (y >= 8) & (y <= 20) & (z >= -20) & (z <= 2)
    block = (x >= -6) & (x <= 25) & (y >= -26) & (y <= 0) & (z >= -6) & (z <= 24)
    return np.where(block, 2, np.where(bar | foot, 1, 0)).astype(np.uint8)


def case(out, name, zs, tilt_deg=0.0, extra=False):
    t = math.radians(tilt_deg)
    iop = [1, 0, 0, 0, math.cos(t), math.sin(t)]
    study, frame = generate_uid(), generate_uid()
    info = {"dir": os.path.join(out, name, "ct"), "study": study, "frameOfReference": frame, "iop": iop, "zs": zs}
    jj, ii = np.mgrid[0:SIDE, 0:SIDE]
    for which in ["ct"] + (["other"] if extra else []):
        folder = os.path.join(out, name, which)
        os.makedirs(folder)
        series = generate_uid()
        sops, frames = [], {1: [], 2: []}
        for k, z0 in enumerate(zs):
            labels = label_of(X0 + ii, Y0 + jj * math.cos(t), z0 + jj * math.sin(t))
            ds = Dataset()
            ds.SOPClassUID = CT
            ds.SOPInstanceUID = generate_uid()
            ds.StudyInstanceUID = study
            ds.SeriesInstanceUID = series
            ds.FrameOfReferenceUID = frame
            ds.PatientName = "MPR^MASK^" + name.upper()
            ds.PatientID = "MPRMASK" + name.upper()
            ds.StudyDate = "20260101"
            ds.Modality = "CT"
            ds.SeriesDescription = "mask " + which
            ds.SeriesNumber = 1 if which == "ct" else 2
            ds.InstanceNumber = k + 1
            ds.ImagePositionPatient = [X0, Y0, z0]
            ds.ImageOrientationPatient = [round(v, 8) for v in iop]
            ds.PixelSpacing = [1, 1]
            ds.SliceThickness = 2
            if tilt_deg:
                ds.GantryDetectorTilt = tilt_deg
            ds.Rows = ds.Columns = SIDE
            ds.SamplesPerPixel = 1
            ds.PhotometricInterpretation = "MONOCHROME2"
            ds.BitsAllocated = ds.BitsStored = 16
            ds.HighBit = 15
            ds.PixelRepresentation = 1
            ds.RescaleSlope, ds.RescaleIntercept = 1, 0
            ds.WindowCenter, ds.WindowWidth = 450, 900
            ds.PixelData = np.array([0, 500, 900], dtype=np.int16)[labels].tobytes()
            meta = FileMetaDataset()
            meta.MediaStorageSOPClassUID = CT
            meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
            meta.TransferSyntaxUID = "1.2.840.10008.1.2.1"
            ds.file_meta = meta
            ds.save_as(os.path.join(folder, f"{k:03d}.dcm"), enforce_file_format=True)
            sops.append(ds.SOPInstanceUID)
            for n in (1, 2):
                m = (labels == n).astype(np.uint8)
                if m.any():
                    frames[n].append({"sopInstanceUid": ds.SOPInstanceUID, "imagePositionPatient": [X0, Y0, z0],
                                      "mask": base64.b64encode(m.tobytes()).decode()})
        if which == "ct":
            info.update({"series": series, "frames1": frames[1], "frames2": frames[2]})
        else:
            info.update({"otherDir": folder, "otherSeries": series})
    return info


def main():
    out = sys.argv[1]
    plain = [-40.0 + 2 * k for k in range(40)]
    uneven = [z for z in plain if z not in (-10.0, 12.0)]
    tilted = [-60.0 + 2 * k for k in range(55)]
    json.dump({"plain": case(out, "plain", plain, extra=True), "tilt": case(out, "tilt", tilted, 20.0),
               "uneven": case(out, "uneven", uneven)}, sys.stdout)


main()
