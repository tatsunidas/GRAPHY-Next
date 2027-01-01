"""
画素値が患者座標の一次式になる PET の合成データ（DICOM）を作る。ガントリ傾斜（スライスごとに y がずれる）。

    python make-linear-field-pet.py <出力フォルダ> [--no-tilt]   （--no-tilt は傾斜なし）

64×64 画素（1 mm）、20 枚（z 3 mm、y 0.75 mm ずつ）。値 [Bq/mL] = 2500 + 20x − 30y + 5z（y は最大で 78 mm。全画素が正）。
体重 60 kg・投与 2.0e8 Bq（1 時間前）・半減期 6586.2 s。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, PositronEmissionTomographyImageStorage, generate_uid

out = sys.argv[1]
SHEAR = 0.0 if "--no-tilt" in sys.argv else 0.75
os.makedirs(out, exist_ok=True)
study, series, frame = generate_uid(), generate_uid(), generate_uid()
for k in range(20):
    ipp = [0.0, SHEAR * k, 3.0 * k]
    j, i = np.mgrid[0:64, 0:64].astype(np.float64)
    value = 2500 + 20 * (ipp[0] + i) - 30 * (ipp[1] + j) + 5 * ipp[2]
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = PositronEmissionTomographyImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = PositronEmissionTomographyImageStorage
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID, ds.Modality = "Phantom^LinearField", "LINEAR-PT", "PT"
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.StudyDate, ds.SeriesNumber, ds.InstanceNumber = "20260101", 1, k + 1
    ds.SeriesDescription = "LINEAR FIELD PT PHANTOM"
    ds.ImageType = ["ORIGINAL", "PRIMARY"]
    ds.Units, ds.DecayCorrection = "BQML", "START"
    ds.SeriesDate, ds.SeriesTime, ds.AcquisitionDate, ds.AcquisitionTime = "20260101", "100000", "20260101", "100000"
    ds.PatientWeight = 60
    dose = Dataset()
    dose.RadiopharmaceuticalStartTime = "090000"
    dose.RadionuclideTotalDose = 2.0e8
    dose.RadionuclideHalfLife = 6586.2
    ds.RadiopharmaceuticalInformationSequence = [dose]
    ds.ImagePositionPatient = ipp
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1.0, 1.0]
    ds.SliceThickness = 3.0
    ds.Rows, ds.Columns = 64, 64
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 1
    ds.RescaleSlope, ds.RescaleIntercept = 0.25, 0
    ds.WindowCenter, ds.WindowWidth = 2500, 3000
    ds.PixelData = np.round(value / 0.25).astype(np.int16).tobytes()
    ds.save_as(os.path.join(out, f"{k:03d}.dcm"), enforce_file_format=True)
