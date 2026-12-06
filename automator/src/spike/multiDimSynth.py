"""roiSignalMultiDimCheck.ts 用の検査データ（合成・患者情報なし・UID は毎回新規）。各セルは一意の定数で塗る。
  mr5d/   MR 1 SOP＝1 スライス。Z=3（IPP を 3 mm 間隔）・C=2（EchoNumbers 1..2）・T=2（TemporalPositionIdentifier 1..2）の 12 枚。
          値 = 1000*(t+1) + 100*(c+1) + 10*(z+1)
  xashot/ XA 2 SOP（Shot）× 各 5 フレーム。値 = 30 + 100*shot + 20*frame（8 bit）
使い方: python3 -I multiDimSynth.py <出力ディレクトリ>
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
MR = "1.2.840.10008.5.1.4.1.1.4"
XA = "1.2.840.10008.5.1.4.1.1.12.1"


def base(cls, mod, study, series, pid, desc):
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.MediaStorageSOPClassUID = cls
    ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.file_meta.ImplementationClassUID = generate_uid()
    ds.SOPClassUID = cls
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
    ds.Modality = mod
    ds.PatientName, ds.PatientID = "MDIM^SYNTH", pid
    ds.StudyDescription, ds.SeriesDescription = "multidim", desc
    ds.StudyDate = "20260105"
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.PixelRepresentation = 0
    return ds


truth = {}
# ── MR 5D ──
st, se = generate_uid(), generate_uid()
d = os.path.join(out, "mr5d")
os.makedirs(d, exist_ok=True)
n = 0
for t in range(2):
    for c in range(2):
        for z in range(3):
            n += 1
            ds = base(MR, "MR", st, se, "MDIM1", "mr z3 c2 t2")
            ds.InstanceNumber = n
            ds.Rows = ds.Columns = 32
            ds.BitsAllocated = ds.BitsStored = 16
            ds.HighBit = 15
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [0.0, 0.0, 3.0 * z]
            ds.SliceLocation = 3.0 * z
            ds.SliceThickness = 3.0
            ds.PixelSpacing = [1.0, 1.0]
            ds.EchoNumbers = c + 1
            ds.EchoTime = 10.0 * (c + 1)
            ds.TemporalPositionIdentifier = t + 1
            ds.AcquisitionNumber = 1
            v = 1000 * (t + 1) + 100 * (c + 1) + 10 * (z + 1)
            ds.PixelData = np.full((32, 32), v, dtype=np.uint16).tobytes()
            ds.save_as(os.path.join(d, f"{n:03d}.dcm"), enforce_file_format=True)
truth["mr5d"] = {"study": str(st), "series": str(se), "nz": 3, "nc": 2, "nt": 2}

# ── XA 2 Shot × 5 Frame ──
st, se = generate_uid(), generate_uid()
d = os.path.join(out, "xashot")
os.makedirs(d, exist_ok=True)
for shot in range(2):
    ds = base(XA, "XA", st, se, "MDIM2", "xa 2 shots x 5 frames")
    ds.InstanceNumber = shot + 1
    ds.ContentTime = f"10{shot}000"
    ds.AcquisitionTime = f"10{shot}000"
    ds.NumberOfFrames = 5
    ds.Rows = ds.Columns = 64
    ds.BitsAllocated = ds.BitsStored = 8
    ds.HighBit = 7
    ds.PixelSpacing = [0.25, 0.25]
    ds.PixelSpacingCalibrationType = "GEOMETRY"
    ds.ImagerPixelSpacing = [0.3, 0.3]
    ds.FrameTime = 66.0
    ds.FrameIncrementPointer = 0x00181063
    ds.CineRate = 15
    ds.PositionerPrimaryAngle = float(30 * shot)
    ds.PositionerSecondaryAngle = 0.0
    arr = np.concatenate([np.full((64, 64), 30 + 100 * shot + 20 * f, dtype=np.uint8)[None] for f in range(5)])
    ds.PixelData = arr.tobytes()
    ds.save_as(os.path.join(d, f"{shot + 1:03d}.dcm"), enforce_file_format=True)
truth["xashot"] = {"study": str(st), "series": str(se), "shots": 2, "frames": 5}
json.dump(truth, open(os.path.join(out, "truth.json"), "w"))
