"""voiToneViewsCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I voiToneViewsSynth.py <出力ディレクトリ>
  256×256。画素 = 列（0〜255。左から右へ大きくなる）。全シリーズが同じ座標系。
  lin/sig/lut : CT 16 枚。WC128/WW256、SIGMOID WC128/WW128、窓が無く VOI LUT（12 bit・出力 = 4095 × (入力/255)^2）だけ。
  mr/pt       : 線形の MR・PT 16 枚（変更前と同じ明るさかを比べる）。
  fdlin/fdsig/fdlut : CT 3 時相 × 4 スライス。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
frame = generate_uid()
N = 256
pixels = np.arange(N, dtype=np.uint16)[None, :].repeat(N, axis=0)
table = np.round(4095 * (np.arange(N) / 255.0) ** 2).astype(np.uint16)
SOP = {"CT": "1.2.840.10008.5.1.4.1.1.2", "MR": "1.2.840.10008.5.1.4.1.1.4", "PT": "1.2.840.10008.5.1.4.1.1.128"}


def write(name, number, kind="lin", modality="CT", times=1, slices=16):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    for i in range(times * slices):
        t, z = divmod(i, slices)
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = SOP[modality]
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{i:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = SOP[modality]
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^VIEWS"
        ds.PatientID = "SYNTHVIEWS"
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame
        ds.StudyDate = "20261228"
        ds.StudyDescription = "tone views synth"
        ds.SeriesDescription = f"TONE-{name.upper()}-END"
        ds.Modality = modality
        ds.SeriesNumber = number
        ds.InstanceNumber = i + 1
        if times > 1:
            ds.TemporalPositionIdentifier = t + 1
            ds.NumberOfTemporalPositions = times
        ds.Rows = N
        ds.Columns = N
        ds.SamplesPerPixel = 1
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 2.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-128.0, -128.0, float(2 * z)]
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleSlope = 1
        ds.RescaleIntercept = 0
        if kind == "lin":
            ds.WindowCenter, ds.WindowWidth = "128", "256"
        if kind == "sig":
            ds.WindowCenter, ds.WindowWidth = "128", "128"
            ds.VOILUTFunction = "SIGMOID"
        if kind == "lut":
            item = Dataset()
            item.add_new(0x00283002, "US", [N, 0, 12])
            item.add_new(0x00283006, "OW", table.tobytes())
            ds.VOILUTSequence = [item]
        ds.PixelData = pixels.tobytes()
        ds.save_as(path, enforce_file_format=True)


write("lin", 1)
write("sig", 2, "sig")
write("lut", 3, "lut")
write("mr", 4, modality="MR")
write("pt", 5, modality="PT")
write("fdlin", 6, times=3, slices=4)
write("fdsig", 7, "sig", times=3, slices=4)
write("fdlut", 8, "lut", times=3, slices=4)
