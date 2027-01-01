"""MPR・Slicer の重ね合わせの検査（mprFusionCheck.ts）用の合成 DICOM。

前景（PT・BQML）の値は患者座標の 1 次式 f = 40000 + 100x + 150y + 200z。画素の行列・間隔・原点は CT と違う。
幾何を取り違えると、色と値がそのまま数値でずれる。CT は一様な 0 HU の中に、非対称な位置の明るい箱を 1 つ持つ
（断面の座標の読み方を、重ね合わせとは別の描画で確かめる）。

使い方: python3 -I mprFusionSynth.py <出力先>  … 例ごとのフォルダを作り、情報を JSON で出す
必要: numpy・pydicom。
"""
import json
import math
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import generate_uid

CT = "1.2.840.10008.5.1.4.1.1.2"
PT = "1.2.840.10008.5.1.4.1.1.128"


def write(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = "1.2.840.10008.1.2.1"
    ds.file_meta = meta
    ds.is_little_endian, ds.is_implicit_VR = True, False
    ds.save_as(path, write_like_original=False)


def base(name, study, series, frame, sop_class, modality, desc, number, k):
    ds = Dataset()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.FrameOfReferenceUID = frame
    ds.PatientName = "MPR^FUSION^" + name.upper()
    ds.PatientID = "MPRFUSION" + name.upper()
    ds.PatientWeight = "70"
    ds.StudyDate = "20260101"
    ds.Modality = modality
    ds.SeriesDescription = desc
    ds.SeriesNumber = number
    ds.InstanceNumber = k + 1
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    return ds


# x, y, z の範囲（mm・両端を含む）と値
HOT = [((15, 27), (-62, -48), (18, 30), 100000), ((-18, -9), (20, 34), (-34, -22), 60000)]


def case(out, name, zs, tilt_deg=0.0, same_frame=True, hot=False):
    t = math.radians(tilt_deg)
    iop = [1, 0, 0, 0, round(math.cos(t), 8), round(math.sin(t), 8)]
    study, frame = generate_uid(), generate_uid()
    folder = os.path.join(out, name)
    os.makedirs(folder)
    ct_series, pt_series = generate_uid(), generate_uid()
    jj, ii = np.mgrid[0:128, 0:128]
    for k, z0 in enumerate(zs):
        x = -64.0 + ii
        y = -64.0 + jj * math.cos(t)
        z = z0 + jj * math.sin(t)
        box = (x >= 5) & (x <= 35) & (y >= -35) & (y <= -12) & (z >= -8) & (z <= 22)
        ds = base(name, study, ct_series, frame, CT, "CT", "CT background", 1, k)
        ds.ImagePositionPatient = [-64, -64, z0]
        ds.ImageOrientationPatient = iop
        ds.PixelSpacing = [1, 1]
        ds.SliceThickness = 2.5
        ds.Rows = ds.Columns = 128
        ds.PixelRepresentation = 1
        ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 1, 0, "HU"
        ds.WindowCenter, ds.WindowWidth = 40, 400
        ds.PixelData = np.where(box, 1000, 0).astype(np.int16).tobytes()
        write(ds, os.path.join(folder, f"ct{k:03d}.dcm"))

    # 前景: 行列 50×40、間隔 3.5（行）×3.0（列）、x は -30 から（CT の左側は前景の外）
    rows, cols, sy, sx, x0, y0 = 50, 40, 3.5, 3.0, -30.0, -90.0
    pt_frame = frame if same_frame else generate_uid()
    jj, ii = np.mgrid[0:rows, 0:cols]
    pzs = [-50.0 + 4 * k for k in range(26)]
    for k, z in enumerate(pzs):
        value = 40000 + 100 * (x0 + ii * sx) + 150 * (y0 + jj * sy) + 200 * z
        if hot:
            # 一様な 1000 の中に、非対称な位置の明るい箱を 2 つ（最大値投影の位置と向きを見る）
            x, y = x0 + ii * sx, y0 + jj * sy
            value = np.full(ii.shape, 1000.0)
            for (ax, ay, az, peak) in HOT:
                value[(x >= ax[0]) & (x <= ax[1]) & (y >= ay[0]) & (y <= ay[1]) & (az[0] <= z <= az[1])] = peak
        ds = base(name, study, pt_series, pt_frame, PT, "PT", "PT foreground", 2, k)
        ds.ImagePositionPatient = [x0, y0, z]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing = [sy, sx]
        ds.SliceThickness = 4
        ds.Rows, ds.Columns = rows, cols
        ds.PixelRepresentation = 0
        ds.Units = "BQML"
        ds.RescaleSlope, ds.RescaleIntercept = 2, 0
        ds.WindowCenter, ds.WindowWidth = (50000, 100000) if hot else (40000, 50000)
        ds.PixelData = np.round(value / 2).astype(np.uint16).tobytes()
        write(ds, os.path.join(folder, f"pt{k:03d}.dcm"))
    return {"dir": folder, "count": len(zs) + len(pzs), "ptSeries": pt_series}


if __name__ == "__main__":
    out = sys.argv[1]
    plain = [-40.0 + 2.5 * k for k in range(33)]
    print(json.dumps({
        "plain": case(out, "plain", plain),
        "tilt": case(out, "tilt", plain, tilt_deg=20.0),
        "uneven": case(out, "uneven", [z for i, z in enumerate(plain) if i not in (9, 10, 23)]),
        "frame": case(out, "frame", plain, same_frame=False),
        "hot": case(out, "hot", plain, hot=True),
    }))
