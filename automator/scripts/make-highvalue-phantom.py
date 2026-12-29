"""
16bit を超える値と小数を持つ合成データ（DICOM）を作る。

    python make-highvalue-phantom.py <出力フォルダ> [pet|mr|ct]

64×64 画素（1 mm）、20 枚（間隔 3 mm）。RescaleSlope 2.5。
中央の 32×32 画素は 50002.5、ほかは 2.5。単位は pet が BQML（Units）、mr が ms（RescaleType）、
ct が mg/ml（RescaleType。HU ではない CT の計算画像）。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import (CTImageStorage, ExplicitVRLittleEndian, MRImageStorage,
                         PositronEmissionTomographyImageStorage, generate_uid)

out = sys.argv[1]
kind = sys.argv[2] if len(sys.argv) > 2 else "pet"
sop_class, modality = {"pet": (PositronEmissionTomographyImageStorage, "PT"),
                       "mr": (MRImageStorage, "MR"),
                       "ct": (CTImageStorage, "CT")}[kind]
os.makedirs(out, exist_ok=True)
study, series, frame = generate_uid(), generate_uid(), generate_uid()
for k in range(20):
    px = np.ones((64, 64), np.int16)
    px[16:48, 16:48] = 20001
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID, ds.Modality = "Phantom^HighValue", f"HIGHVALUE-{modality}", modality
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.StudyDate, ds.SeriesNumber, ds.InstanceNumber = "20260101", 1, k + 1
    ds.SeriesDescription = f"HIGH VALUE {modality} PHANTOM"
    ds.ImageType = ["ORIGINAL", "PRIMARY"]
    if kind == "pet":
        ds.Units = "BQML"
        ds.DecayCorrection = "START"
        ds.SeriesDate, ds.SeriesTime, ds.AcquisitionDate, ds.AcquisitionTime = "20260101", "100000", "20260101", "100000"
        ds.PatientWeight = 60
        dose = Dataset()
        dose.RadiopharmaceuticalStartTime = "090000"
        dose.RadionuclideTotalDose = 2.0e8
        dose.RadionuclideHalfLife = 6586.2
        ds.RadiopharmaceuticalInformationSequence = [dose]
    else:
        ds.RescaleType = "ms" if kind == "mr" else "mg/ml"
    ds.ImagePositionPatient = [0.0, 0.0, 3.0 * k]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1.0, 1.0]
    ds.SliceThickness = 3.0
    ds.Rows, ds.Columns = 64, 64
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 1
    ds.RescaleSlope, ds.RescaleIntercept = 2.5, 0
    ds.WindowCenter, ds.WindowWidth = 25000, 50000
    ds.PixelData = px.tobytes()
    ds.save_as(os.path.join(out, f"{k:03d}.dcm"), enforce_file_format=True)
