"""合成の CT 4 シリーズ（患者情報なし）。#1・#2 は心位相つき（%RR の順と取得時刻の順が逆）、#3・#4 は心位相なし。"""
import sys
from pathlib import Path

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

out = Path(sys.argv[1])
study, frame_of_reference = generate_uid(), generate_uid()
for number, phase, time in [(1, 75.0, "100000"), (2, 0.0, "100001"), (3, None, "100002"), (4, None, "100003")]:
    series = generate_uid()
    for k in range(4):
        d = Dataset()
        d.SOPClassUID, d.SOPInstanceUID = CTImageStorage, generate_uid()
        d.StudyInstanceUID, d.SeriesInstanceUID, d.FrameOfReferenceUID = study, series, frame_of_reference
        d.PatientName, d.PatientID, d.Modality = "Synthetic^Phase", "SYNTH-PHASE", "CT"
        d.StudyDate = d.SeriesDate = d.AcquisitionDate = "20260101"
        d.StudyTime = "100000"
        d.SeriesTime = d.AcquisitionTime = time
        d.SeriesNumber, d.InstanceNumber = number, k + 1
        d.SeriesDescription = f"phase series {number}"
        if phase is not None:
            d.NominalPercentageOfCardiacPhase = phase
        d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        d.ImagePositionPatient = [0, 0, k * 2.0]
        d.PixelSpacing, d.SliceThickness = [1.0, 1.0], 2.0
        d.Rows = d.Columns = 32
        d.SamplesPerPixel, d.PhotometricInterpretation = 1, "MONOCHROME2"
        d.BitsAllocated, d.BitsStored, d.HighBit, d.PixelRepresentation = 16, 16, 15, 1
        d.RescaleIntercept, d.RescaleSlope = 0, 1
        d.WindowCenter, d.WindowWidth = 100, 400
        a = np.full((32, 32), -1000, np.int16)
        a[8:24, 8:24] = 40 * number + k
        d.PixelData = a.tobytes()
        d.file_meta = FileMetaDataset()
        d.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        d.file_meta.MediaStorageSOPClassUID = d.SOPClassUID
        d.file_meta.MediaStorageSOPInstanceUID = d.SOPInstanceUID
        out.mkdir(parents=True, exist_ok=True)
        d.save_as(out / f"s{number}_{k}.dcm", enforce_file_format=True)
