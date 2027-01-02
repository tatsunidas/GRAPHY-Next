"""傾いた前景の重ね合わせの検査（fusionShearCheck.ts）用の合成 DICOM。

前景（PT・BQML）の値は患者座標の 1 次式 f = 40000 + 100x + 150y + 200z。位置の取り違えはそのまま数値のずれになる。
背景 CT の画素値はスライス番号 k（0〜）なので、画面の値から今の断面が分かる。

- shear : CT は軸位。PT も軸位の向きだが、スライスごとに y が z に比例してずれる（面内のずれ）
- gantry: CT と PT がともに 20° の傾き（IOP が傾き、IPP は z にだけ進む）
- gap   : 傾きなし。PT の途中が 24 mm 空いている

使い方: python3 -I fusionShearSynth.py <出力先>。必要: numpy・pydicom。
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
T = math.tan(math.radians(20.0))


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
    ds.PatientName = "FUSION^SHEAR^" + name.upper()
    ds.PatientID = "FUSIONSHEAR" + name.upper()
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


def case(out, name, tilt_deg, shear_per_z, pzs):
    t = math.radians(tilt_deg)
    iop = [1, 0, 0, 0, round(math.cos(t), 8), round(math.sin(t), 8)]
    study, frame = generate_uid(), generate_uid()
    folder = os.path.join(out, name)
    os.makedirs(folder)
    ct_series, pt_series = generate_uid(), generate_uid()
    zs = [-40.0 + 2.5 * k for k in range(33)]
    for k, z0 in enumerate(zs):
        ds = base(name, study, ct_series, frame, CT, "CT", "CT background", 1, k)
        ds.ImagePositionPatient = [-64, -64, z0]
        ds.ImageOrientationPatient = iop
        ds.PixelSpacing = [1, 1]
        ds.SliceThickness = 2.5
        ds.Rows = ds.Columns = 128
        ds.PixelRepresentation = 1
        ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 1, 0, "HU"
        ds.WindowCenter, ds.WindowWidth = 40, 400
        ds.PixelData = np.full((128, 128), k, np.int16).tobytes()
        write(ds, os.path.join(folder, f"ct{k:03d}.dcm"))

    rows, cols, sy, sx, x0, y0 = 50, 40, 3.5, 3.0, -30.0, -90.0
    jj, ii = np.mgrid[0:rows, 0:cols]
    origins = []
    for k, z in enumerate(pzs):
        origin = [x0, round(y0 + shear_per_z * (z - pzs[0]), 6), z]
        origins.append(origin)
        x = origin[0] + ii * sx
        y = origin[1] + jj * sy * math.cos(t)
        zz = origin[2] + jj * sy * math.sin(t)
        value = 40000 + 100 * x + 150 * y + 200 * zz
        ds = base(name, study, pt_series, frame, PT, "PT", "PT foreground", 2, k)
        ds.ImagePositionPatient = origin
        ds.ImageOrientationPatient = iop
        ds.PixelSpacing = [sy, sx]
        ds.SliceThickness = 4
        ds.Rows, ds.Columns = rows, cols
        ds.PixelRepresentation = 0
        ds.Units = "BQML"
        ds.RescaleSlope, ds.RescaleIntercept = 2, 0
        ds.WindowCenter, ds.WindowWidth = 40000, 50000
        ds.PixelData = np.round(value / 2).astype(np.uint16).tobytes()
        write(ds, os.path.join(folder, f"pt{k:03d}.dcm"))
    return {"dir": folder, "count": len(zs) + len(pzs), "iop": iop, "zs": zs, "origins": origins, "cols": cols, "rows": rows, "sx": sx, "sy": sy}


if __name__ == "__main__":
    out = sys.argv[1]
    even = [-50.0 + 4 * k for k in range(26)]
    print(json.dumps({
        "shear": case(out, "shear", 0.0, T, even),
        "gantry": case(out, "gantry", 20.0, 0.0, [-80.0 + 4 * k for k in range(41)]),
        "gap": case(out, "gap", 0.0, 0.0, [z for z in even if z not in (-6, -2, 2, 6, 10)]),
    }))
