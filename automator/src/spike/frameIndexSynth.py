"""frameIndexProbe.ts 用の検査データ。多フレーム XA（非圧縮 8 bit・8 フレーム）。フレーム k（0 始まり）は全画素が 20+25k。
患者情報は合成の値だけ。UID は毎回新しく作る。使い方: python3 -I frameIndexSynth.py <出力ディレクトリ>
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
N = int(sys.argv[2]) if len(sys.argv) > 2 else 8
SZ = int(sys.argv[3]) if len(sys.argv) > 3 else 64
name = sys.argv[4] if len(sys.argv) > 4 else "xa-mf"
os.makedirs(os.path.join(out, name), exist_ok=True)
study, series = generate_uid(), generate_uid()
ds = Dataset()
ds.file_meta = FileMetaDataset()
ds.file_meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.12.1"
ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
ds.file_meta.ImplementationClassUID = generate_uid()
ds.SOPClassUID = ds.file_meta.MediaStorageSOPClassUID
ds.SOPInstanceUID = generate_uid()
ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
ds.Modality = "XA"
ds.PatientName, ds.PatientID = "FRMIDX^SYNTH", "FRMIDX1"
ds.StudyDescription, ds.SeriesDescription = "frameidx", f"xa multiframe {N} x {SZ}"
ds.StudyDate = "20260105"
ds.SpecificCharacterSet = "ISO_IR 192"
ds.InstanceNumber = 1
ds.NumberOfFrames = N
ds.Rows = ds.Columns = SZ
ds.SamplesPerPixel = 1
ds.PhotometricInterpretation = "MONOCHROME2"
ds.BitsAllocated = ds.BitsStored = 8
ds.HighBit = 7
ds.PixelRepresentation = 0
ds.ImagerPixelSpacing = [0.3, 0.3]
ds.PixelSpacing = [0.25, 0.25]
ds.PixelSpacingCalibrationType = "GEOMETRY"
ds.FrameTime = 66.0
ds.FrameIncrementPointer = 0x00181063
ds.CineRate = 15
ds.PositionerPrimaryAngle = 0.0
ds.PositionerSecondaryAngle = 0.0
vals = [150 if k == 0 else 100 + (120 * k) // max(1, N - 1) for k in range(N)]
arr = np.concatenate([np.full((SZ, SZ), v, dtype=np.uint8)[None] for v in vals])
ds.PixelData = arr.tobytes()
ds.save_as(os.path.join(out, name, "001.dcm"), enforce_file_format=True)
json.dump({"study": str(study), "series": str(series), "frames": N, "values": vals}, open(os.path.join(out, name + ".truth.json"), "w"))
