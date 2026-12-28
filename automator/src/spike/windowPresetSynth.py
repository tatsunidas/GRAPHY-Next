"""windowPresetCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I windowPresetSynth.py <出力ディレクトリ>
  画像は 256×256、1 検査 4 シリーズ（各 4 枚）。左上の 1/4 は幅 4 列の縦じま（2 値）、左上隅の 16×16 は最大値の目印。
  ct    : CT・窓 1 組（40 / 400）。左上のしまは 200 / 300、ほかは左から右への勾配。
  multi : CT・窓 2 組（40 / 400 と −600 / 1500）。
  mr    : MR・窓 1 組（500 / 900）。
  pet   : PT・BQML。体重・投与量・時刻つき（SUVbw を計算できる）。窓の指定なし。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
frame_uid = generate_uid()
N = 256
col = np.arange(N, dtype=np.int64)[None, :].repeat(N, axis=0)


def image(base, stripe_lo, stripe_hi):
    a = base.copy()
    a[:128, :128] = np.where((col[:128, :128] // 4) % 2 == 0, stripe_lo, stripe_hi)
    a[:16, :16] = int(base.max())
    return a


def write(name, number, modality, sop_class, pixels, wc=None, ww=None):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    for z in range(4):
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = sop_class
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{z:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = sop_class
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^WLP"
        ds.PatientID = "SYNTHWLP"
        ds.PatientWeight = 70
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame_uid
        ds.StudyDate = "20261227"
        ds.SeriesDate = ds.AcquisitionDate = "20261227"
        ds.SeriesTime = ds.AcquisitionTime = "100000"
        ds.StudyDescription = "wl preset synth"
        ds.SeriesDescription = f"WLP-{name.upper()}-END"
        ds.Modality = modality
        ds.SeriesNumber = number
        ds.InstanceNumber = z + 1
        ds.Rows = ds.Columns = N
        ds.SamplesPerPixel = 1
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 2.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-128.0, -128.0, float(2 * z)]
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleSlope = 1
        ds.RescaleIntercept = 0
        if wc is not None:
            ds.WindowCenter = wc
            ds.WindowWidth = ww
        if modality == "PT":
            ds.Units = "BQML"
            ds.DecayCorrection = "START"
            ds.CorrectedImage = ["DECY", "ATTN"]
            item = Dataset()
            item.RadiopharmaceuticalStartTime = "100000"
            item.RadionuclideTotalDose = "370000000"
            item.RadionuclideHalfLife = "6586.2"
            ds.RadiopharmaceuticalInformationSequence = Sequence([item])
        ds.PixelData = pixels.astype(np.uint16).tobytes()
        ds.save_as(path, enforce_file_format=True)


CT = "1.2.840.10008.5.1.4.1.1.2"
MR = "1.2.840.10008.5.1.4.1.1.4"
PT = "1.2.840.10008.5.1.4.1.1.128"
write("ct", 1, "CT", CT, image(col * 4, 200, 300), "40", "400")
write("multi", 2, "CT", CT, image(col * 4, 200, 300), ["40", "-600"], ["400", "1500"])
write("mr", 3, "MR", MR, image(col * 4, 200, 300), "500", "900")
write("pet", 4, "PT", PT, image(col * 100, 5000, 20000))
print("ok")
