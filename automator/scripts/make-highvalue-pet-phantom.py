"""
16bit を超える値と小数を持つ合成 PET（DICOM, Units=BQML）を作る。

    python make-highvalue-pet-phantom.py <出力フォルダ>

64×64 画素（1 mm）、20 枚（間隔 3 mm）。RescaleSlope 2.5。
中央の 32×32 画素は 50002.5 Bq/mL、ほかは 2.5 Bq/mL。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, PositronEmissionTomographyImageStorage, generate_uid

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
study, series, frame = generate_uid(), generate_uid(), generate_uid()
for k in range(20):
    px = np.ones((64, 64), np.int16)
    px[16:48, 16:48] = 20001
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = PositronEmissionTomographyImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = PositronEmissionTomographyImageStorage
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName, ds.PatientID, ds.Modality = "Phantom^HighValue", "HIGHVALUE-PHANTOM", "PT"
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.StudyDate, ds.SeriesNumber, ds.InstanceNumber = "20260101", 1, k + 1
    ds.SeriesDescription = "HIGH VALUE PET PHANTOM"
    ds.ImageType = ["ORIGINAL", "PRIMARY"]
    ds.Units = "BQML"
    ds.DecayCorrection = "START"
    ds.SeriesDate, ds.SeriesTime, ds.AcquisitionDate, ds.AcquisitionTime = "20260101", "100000", "20260101", "100000"
    ds.PatientWeight = 60
    dose = Dataset()
    dose.RadiopharmaceuticalStartTime = "090000"
    dose.RadionuclideTotalDose = 2.0e8
    dose.RadionuclideHalfLife = 6586.2
    ds.RadiopharmaceuticalInformationSequence = [dose]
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
