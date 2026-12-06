"""roiPointPositionCheck.ts 用の検査データ。患者情報は合成の値だけ。毎回 UID を新しく作る。

使い方: python3 -I roiPointPositionSynth.py <出力ディレクトリ> [<実データの XA の DICOM>]
  ct-oblique/      斜位の CT（IOP・IPP を既知の値で書く。画素間隔は行・列で異なる）3 枚
  xa-detector/     XA 1 枚。ImagerPixelSpacing だけ（SID・SOD・倍率なし＝倍率未補正＝校正できていない）
  xa-calibrated/   XA 1 枚。PixelSpacing（0.25）＋ PixelSpacingCalibrationType=GEOMETRY ＋ ImagerPixelSpacing（0.4）
  xa-nospacing/    XA 1 枚。画素間隔の記載が全く無い
  truth.json       幾何の真値と各シリーズの UID
  real-xa.json / real-xa-frames.bin   （実データを渡したときだけ）UID・フレーム数・各フレームの生の画素（8 bit）
"""
import json
import os
import sys

import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
real = sys.argv[2] if len(sys.argv) > 2 else None
os.makedirs(out, exist_ok=True)

CT = "1.2.840.10008.5.1.4.1.1.2"
XA = "1.2.840.10008.5.1.4.1.1.12.1"


def base(sop_class, modality, study_uid, series_uid, desc, rows, cols):
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.MediaStorageSOPClassUID = sop_class
    ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.file_meta.ImplementationClassUID = generate_uid()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study_uid
    ds.SeriesInstanceUID = series_uid
    ds.Modality = modality
    ds.PatientName = "PTPOS^SYNTH"
    ds.PatientID = "PTPOS1"
    ds.StudyDescription = "pointpos " + desc
    ds.SeriesDescription = desc
    ds.StudyDate = "20260105"
    ds.AccessionNumber = "PP" + desc[:4]
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.Rows, ds.Columns = rows, cols
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    return ds


def ramp(rows, cols):
    r, c = np.mgrid[0:rows, 0:cols]
    return (r * 7 + c * 3 + 100).astype(np.uint16)


def save(ds, path, arr):
    ds.PixelData = arr.tobytes()
    ds.save_as(path, enforce_file_format=True)


truth = {}

# ── 斜位の CT ────────────────────────────────────────────────
rowc = np.array([0.8660254037844386, 0.5, 0.0])
colc = np.array([-0.5 * 0.9396926207859084, 0.8660254037844386 * 0.9396926207859084, 0.3420201433256687])
normal = np.cross(rowc, colc)
assert abs(np.linalg.norm(rowc) - 1) < 1e-9 and abs(np.linalg.norm(colc) - 1) < 1e-9 and abs(np.dot(rowc, colc)) < 1e-9
ipp0 = np.array([-30.5, 12.25, 40.0])
sy, sx = 0.5, 0.8  # PixelSpacing = [行間隔(y), 列間隔(x)]
study, series = generate_uid(), generate_uid()
d = os.path.join(out, "ct-oblique")
os.makedirs(d, exist_ok=True)
ipps = []
for k in range(3):
    ds = base(CT, "CT", study, series, "ct oblique", 64, 64)
    ipp = ipp0 + normal * 2.0 * k
    ds.InstanceNumber = k + 1
    ds.ImagePositionPatient = [float(x) for x in ipp]
    ds.ImageOrientationPatient = [float(x) for x in list(rowc) + list(colc)]
    ds.PixelSpacing = [sy, sx]
    ds.SliceThickness = 2.0
    ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
    save(ds, os.path.join(d, f"{k + 1:03d}.dcm"), ramp(64, 64))
    ipps.append([float(x) for x in ipp])
truth["ct"] = {"study": study, "series": series, "rowCos": rowc.tolist(), "colCos": colc.tolist(), "ipp": ipps, "sx": sx, "sy": sy, "base": [100, 7, 3]}


def xa(name, desc, extra):
    st, se = generate_uid(), generate_uid()
    dd = os.path.join(out, name)
    os.makedirs(dd, exist_ok=True)
    ds = base(XA, "XA", st, se, desc, 64, 64)
    ds.InstanceNumber = 1
    ds.PositionerPrimaryAngle = 0.0
    ds.PositionerSecondaryAngle = 0.0
    for k, v in extra.items():
        setattr(ds, k, v)
    save(ds, os.path.join(dd, "001.dcm"), ramp(64, 64))
    return {"study": st, "series": se}


truth["xaDetector"] = xa("xa-detector", "xa detector only", {"ImagerPixelSpacing": [0.3, 0.3]})
truth["xaCalibrated"] = {
    **xa(
        "xa-calibrated",
        "xa calibrated",
        {"PixelSpacing": [0.25, 0.25], "PixelSpacingCalibrationType": "GEOMETRY", "ImagerPixelSpacing": [0.4, 0.4]},
    ),
    "spacing": 0.25,
}
truth["xaNoSpacing"] = xa("xa-nospacing", "xa no spacing", {})
with open(os.path.join(out, "truth.json"), "w") as f:
    json.dump(truth, f)

# ── 実データの XA（読むだけ。元ファイルは変えない） ───────────────
if real:
    ds = pydicom.dcmread(real)
    arr = ds.pixel_array  # frames, rows, cols（8 bit）
    info = {
        "study": str(ds.StudyInstanceUID),
        "series": str(ds.SeriesInstanceUID),
        "frames": int(getattr(ds, "NumberOfFrames", 1)),
        "rows": int(ds.Rows),
        "cols": int(ds.Columns),
        "bits": int(ds.BitsAllocated),
        "imagerSpacing": [float(x) for x in ds.ImagerPixelSpacing],
        "hasPixelSpacing": "PixelSpacing" in ds,
        "sid": float(ds.DistanceSourceToDetector),
        "sod": float(ds.DistanceSourceToPatient),
        "erm": float(ds.EstimatedRadiographicMagnificationFactor),
    }
    with open(os.path.join(out, "real-xa.json"), "w") as f:
        json.dump(info, f)
    with open(os.path.join(out, "real-xa-frames.bin"), "wb") as f:
        f.write(np.ascontiguousarray(arr.astype(np.uint8)).tobytes())
print(json.dumps(truth))
