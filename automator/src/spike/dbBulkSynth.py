"""dbBulkCheck.ts 用の合成データ: 1 患者 1 検査 1 画像（CT、32×32）を N 件。

画素は検査用で、臨床データではない。使い方: python3 -I dbBulkSynth.py <出力ディレクトリ> <件数>
出力: <dir>/dicom に DICOM、<dir>/truth.json に各検査の UID・患者 ID・SOP UID。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

CT_IMAGE_STORAGE = "1.2.840.10008.5.1.4.1.1.2"


def make(out: str, idx: int) -> dict:
    study_uid, series_uid, sop_uid = generate_uid(), generate_uid(), generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = CT_IMAGE_STORAGE
    meta.MediaStorageSOPInstanceUID = sop_uid
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID, ds.SOPInstanceUID = CT_IMAGE_STORAGE, sop_uid
    pid = f"BULK{idx:03d}"
    ds.PatientID, ds.PatientName = pid, f"BULK^SYNTH{idx:03d}"
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study_uid, series_uid
    ds.StudyDate, ds.StudyTime = f"2026{1 + idx % 12:02d}{1 + idx % 28:02d}", "090000"
    ds.StudyDescription, ds.SeriesDescription = f"bulk check {idx:03d}", "noise"
    ds.SeriesNumber, ds.InstanceNumber, ds.Modality = 1, 1, "CT"
    ds.FrameOfReferenceUID = generate_uid()
    ds.ImagePositionPatient = [0.0, 0.0, 0.0]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing, ds.SliceThickness = [1.0, 1.0], 1.0
    ds.Rows = ds.Columns = 32
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit, ds.PixelRepresentation = 15, 1
    ds.RescaleIntercept, ds.RescaleSlope = 0, 1
    ds.WindowCenter, ds.WindowWidth = 200, 800
    rng = np.random.default_rng(idx)
    ds.PixelData = rng.integers(-200, 400, size=(32, 32), dtype=np.int16).tobytes()
    ds.save_as(os.path.join(out, f"{pid}.dcm"), enforce_file_format=True)
    return {"studyUid": study_uid, "seriesUid": series_uid, "patientId": pid, "sop": sop_uid}


def main(out: str, n: int) -> None:
    os.makedirs(os.path.join(out, "dicom"), exist_ok=True)
    truth = [make(os.path.join(out, "dicom"), i) for i in range(1, n + 1)]
    with open(os.path.join(out, "truth.json"), "w") as f:
        json.dump(truth, f)


main(sys.argv[1], int(sys.argv[2]))
