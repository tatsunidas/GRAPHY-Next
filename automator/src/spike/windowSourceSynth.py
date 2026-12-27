"""windowSourceCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I windowSourceSynth.py <出力ディレクトリ>
  画像は 256×256。勾配は左から右へ大きくなる。
  miss    : CT・4 枚・値 -1000〜1000。窓 2000/100（値と重ならない）。
  partial : CT・4 枚・先頭は全画素 -1024（背景だけ）、ほかは -1000〜1000。窓 40/400。
  later   : CT・4 枚・先頭だけ値が窓の外（-1000〜-800）、ほかは -1000〜1000。窓 40/400。
  tiny    : MR・4 枚・RescaleSlope 1e-12（値域が潰れる）。窓 40/400。
  pad     : CT・4 枚・符号つき・窓の指定なし。左の 1/4 が余白（-2000〜-1990。Value と RangeLimit）、ほかは 0〜1000。
  padwin  : pad と同じ画素で、窓 500/1000 を持つ。
  nopad   : pad と同じ画素で、余白の宣言なし（対照）。
"""
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
frame_uid = generate_uid()
N = 256
col = np.arange(N, dtype=np.float64)[None, :].repeat(N, axis=0)


def write(name, number, modality, slices, wc=None, ww=None, slope=1, intercept=0, signed=True, padding=None):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    sop_class = "1.2.840.10008.5.1.4.1.1.2" if modality == "CT" else "1.2.840.10008.5.1.4.1.1.4"
    for z, stored in enumerate(slices):
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = sop_class
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{z:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = sop_class
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^WINSRC"
        ds.PatientID = "SYNTHWINSRC"
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame_uid
        ds.StudyDate = "20261227"
        ds.StudyDescription = "window source synth"
        ds.SeriesDescription = f"WS-{name.upper()}-END"
        ds.Modality = modality
        ds.SeriesNumber = number
        ds.InstanceNumber = z + 1
        ds.SamplesPerPixel = 1
        ds.Rows = N
        ds.Columns = N
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 4.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-128.0, -128.0, float(4 * z)]
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 1 if signed else 0
        ds.RescaleSlope = str(slope)
        ds.RescaleIntercept = str(intercept)
        if wc is not None:
            ds.WindowCenter = wc
            ds.WindowWidth = ww
        if padding:
            vr = "SS" if signed else "US"
            ds.add_new(0x00280120, vr, padding[0])
            ds.add_new(0x00280121, vr, padding[1])
        ds.PixelData = np.round(stored).astype(np.int16 if signed else np.uint16).tobytes()
        ds.save_as(path, enforce_file_format=True)


full = col / (N - 1) * 2000 - 1000
low = col / (N - 1) * 200 - 1000
write("miss", 1, "CT", [full] * 4, "2000", "100")
write("partial", 2, "CT", [np.full((N, N), -1024.0), full, full, full], "40", "400")
write("later", 3, "CT", [low, full, full, full], "40", "400")
write("tiny", 4, "MR", [col * 100] * 4, "40", "400", slope="0.000000000001")
pad = np.where(col < 64, -2000.0, (col - 64) / 191 * 1000)
pad[:, 32:64] = -1990
write("pad", 5, "CT", [pad] * 4, padding=(-2000, -1990))
write("padwin", 6, "CT", [pad] * 4, "500", "1000", padding=(-2000, -1990))
write("nopad", 7, "CT", [pad] * 4)
print("ok")
