"""lutModalityCheck.ts 用の合成 DICOM（実データが無い条件）。UID は毎回新しく生成する（同じ UID で作り直すとアプリ側に古い宣言が残る）。

使い方: python3 -I lutModalitySynth.py <kind> <出力ディレクトリ>
  m1    : MONOCHROME1・8 bit・単一スライス（モダリティ CR）。画素 = 列（0..255）。低い値ほど白く表示されるのが正しい。
  neg   : MR・16 bit 符号なし・RescaleIntercept=-500・8 スライス。画素 = 列×60 + z×100（列 0..63）→ 校正値 = 画素 − 500（負を含む）。
  bits  : MR・16 bit 符号なし・**BitsStored を 12 と宣言したまま、値は 12 bit を超える**（列×1000、0..63000）・8 スライス。
          旧形式のマップなどで実在する誤った宣言。生のバイトの値が正しい。
"""
import os, sys
import numpy as np
import pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

kind, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
study, series = generate_uid(), generate_uid()
N = 1 if kind == "m1" else 8
R = C = (256 if kind == "m1" else 64)
for z in range(N):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.7" if kind == "m1" else "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(os.path.join(out, f"{z:03d}.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.is_little_endian = True; ds.is_implicit_VR = False
    ds.SOPClassUID = meta.MediaStorageSOPClassUID; ds.SOPInstanceUID = sop
    ds.PatientName = "SYNTH^LUT"; ds.PatientID = "SYNTHLUT-" + kind
    ds.StudyInstanceUID = study; ds.SeriesInstanceUID = series
    ds.StudyDate = "20261204"; ds.StudyDescription = "lut modality synth"; ds.SeriesDescription = f"synth {kind}"
    ds.Modality = "CR" if kind == "m1" else "MR"
    ds.SeriesNumber = 1; ds.InstanceNumber = z + 1
    ds.Rows = R; ds.Columns = C; ds.SamplesPerPixel = 1
    ds.PixelSpacing = [1.0, 1.0]; ds.SliceThickness = 1.0
    if kind != "m1":
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0.0, 0.0, float(z)]
    col = np.arange(C, dtype=np.int64)[None, :].repeat(R, axis=0)
    if kind == "m1":
        ds.PhotometricInterpretation = "MONOCHROME1"; ds.BitsAllocated = 8; ds.BitsStored = 8; ds.HighBit = 7; ds.PixelRepresentation = 0
        arr = col.astype(np.uint8)
    elif kind == "neg":
        ds.PhotometricInterpretation = "MONOCHROME2"; ds.BitsAllocated = 16; ds.BitsStored = 16; ds.HighBit = 15; ds.PixelRepresentation = 0
        ds.RescaleSlope = 1; ds.RescaleIntercept = -500
        arr = (col * 60 + z * 100).astype(np.uint16)
    elif kind == "bits":
        ds.PhotometricInterpretation = "MONOCHROME2"; ds.BitsAllocated = 16; ds.BitsStored = 12; ds.HighBit = 11; ds.PixelRepresentation = 0
        arr = (col * 1000).astype(np.uint16)
    else:
        raise SystemExit("unknown kind")
    ds.PixelData = arr.tobytes()
    ds.save_as(os.path.join(out, f"{z:03d}.dcm"), write_like_original=False)
print("ok", kind, N)
