"""voiToneCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I voiToneSynth.py <出力ディレクトリ>
  CT・256×256・16 枚。画素 = 列（0〜255。左から右へ大きくなる）。
  sig  : VOI LUT Function = SIGMOID・WC 128 / WW 128。
  lut  : 窓が無く VOI LUT Sequence だけ（12 bit・256 項目・出力 = 4095 × (入力/255)^2）。
  both : WC 128 / WW 256 と、lut と同じ表の両方。
  lin  : WC 128 / WW 256 だけ。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
N = 256
pixels = np.arange(N, dtype=np.uint16)[None, :].repeat(N, axis=0)
table = np.round(4095 * (np.arange(N) / 255.0) ** 2).astype(np.uint16)
CT = "1.2.840.10008.5.1.4.1.1.2"


def write(name, number, window=None, function=None, lut=False):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    frame = generate_uid()
    for z in range(16):
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = CT
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{z:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = CT
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^TONE"
        ds.PatientID = "SYNTHTONE"
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame
        ds.StudyDate = "20261227"
        ds.StudyDescription = "tone synth"
        ds.SeriesDescription = f"TONE-{name.upper()}-END"
        ds.Modality = "CT"
        ds.SeriesNumber = number
        ds.InstanceNumber = z + 1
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
        if window:
            ds.WindowCenter, ds.WindowWidth = window
        if function:
            ds.VOILUTFunction = function
        if lut:
            item = Dataset()
            item.add_new(0x00283002, "US", [N, 0, 12])
            item.add_new(0x00283006, "OW", table.tobytes())
            ds.VOILUTSequence = [item]
        ds.PixelData = pixels.tobytes()
        ds.save_as(path, enforce_file_format=True)


write("lin", 1, window=("128", "256"))
write("sig", 2, window=("128", "128"), function="SIGMOID")
write("lut", 3, lut=True)
write("both", 4, window=("128", "256"), lut=True)
