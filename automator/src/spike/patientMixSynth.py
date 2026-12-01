"""patientMixCheck.ts 用の合成データ: ID が部分一致で重なる 2 患者（P1 と P10）、各 1 検査・1 画像（CT、32×32）。

画素は検査用で、臨床データではない。使い方: python3 -I patientMixSynth.py <出力ディレクトリ>
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

CT_IMAGE_STORAGE = "1.2.840.10008.5.1.4.1.1.2"
PATIENTS = [("MIX1", "MIXONE^SYNTH", "19700101", "F"), ("MIX10", "MIXTEN^SYNTH", "19851231", "M")]


def make(out: str, idx: int, pid: str, name: str, birth: str, sex: str) -> dict:
    study_uid, series_uid, sop_uid = generate_uid(), generate_uid(), generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = CT_IMAGE_STORAGE
    meta.MediaStorageSOPInstanceUID = sop_uid
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID, ds.SOPInstanceUID = CT_IMAGE_STORAGE, sop_uid
    ds.PatientID, ds.PatientName, ds.PatientBirthDate, ds.PatientSex = pid, name, birth, sex
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study_uid, series_uid
    ds.StudyDate, ds.StudyTime = f"2026010{idx}", "090000"
    ds.StudyDescription, ds.SeriesDescription = f"desc-{pid}", "noise"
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


def main(out: str) -> None:
    os.makedirs(os.path.join(out, "dicom"), exist_ok=True)
    truth = [make(os.path.join(out, "dicom"), i + 1, *p) for i, p in enumerate(PATIENTS)]
    with open(os.path.join(out, "truth.json"), "w") as f:
        json.dump(truth, f)


main(sys.argv[1])
