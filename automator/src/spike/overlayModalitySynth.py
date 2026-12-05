"""overlayModalityCheck.ts 用の合成データ: 同一患者の CT 検査と MR 検査（各 1 シリーズ・32×32×4）。

画素は検査用で、臨床データではない。使い方: python3 -I overlayModalitySynth.py <出力ディレクトリ>
出力: <dir>/ct, <dir>/mr に DICOM、<dir>/truth.json に UID と、4 隅に出るはずの値。毎回 UID を新しく作る。
"""
import json
import os
import sys

import numpy as np
import pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

CT_IMAGE_STORAGE = "1.2.840.10008.5.1.4.1.1.2"
MR_IMAGE_STORAGE = "1.2.840.10008.5.1.4.1.1.4"
ROWS = COLS = 32
SLICES = 4


def make_study(out: str, modality: str) -> dict:
    os.makedirs(out, exist_ok=True)
    sop_class = CT_IMAGE_STORAGE if modality == "CT" else MR_IMAGE_STORAGE
    study_uid, series_uid, for_uid = generate_uid(), generate_uid(), generate_uid()
    desc = f"ovl {modality.lower()} study"
    rng = np.random.default_rng(1 if modality == "CT" else 2)
    for k in range(SLICES):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = sop_class
        sop_uid = generate_uid()
        meta.MediaStorageSOPInstanceUID = sop_uid
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.ImplementationClassUID = generate_uid()
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID, ds.SOPInstanceUID = sop_class, sop_uid
        ds.PatientID, ds.PatientName = "OVLSYN1", "OVL^SYNTH"
        ds.StudyInstanceUID, ds.SeriesInstanceUID = study_uid, series_uid
        ds.StudyDate, ds.StudyTime = "20260105", "090000"
        ds.StudyDescription, ds.SeriesDescription = desc, "noise"
        ds.SeriesNumber, ds.InstanceNumber = 1, k + 1
        ds.Modality = modality
        if modality == "CT":
            ds.KVP = "120"
            ds.XRayTubeCurrent = 250
        else:
            ds.RepetitionTime = "500"
            ds.EchoTime = "15"
        ds.FrameOfReferenceUID = for_uid
        ds.ImagePositionPatient = [0.0, 0.0, float(k)]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing, ds.SliceThickness = [1.0, 1.0], 1.0
        ds.Rows, ds.Columns = ROWS, COLS
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit, ds.PixelRepresentation = 15, 0
        ds.WindowCenter, ds.WindowWidth = 200, 400
        ds.PixelData = rng.integers(0, 400, size=(ROWS, COLS), dtype=np.uint16).tobytes()
        ds.save_as(os.path.join(out, f"i_{k + 1:03d}.dcm"), enforce_file_format=True)
    return {"studyUid": study_uid, "seriesUid": series_uid, "desc": desc, "modality": modality}


def main(out: str) -> None:
    truth = {"ct": make_study(os.path.join(out, "ct"), "CT"), "mr": make_study(os.path.join(out, "mr"), "MR")}
    json.dump(truth, open(os.path.join(out, "truth.json"), "w"))


if __name__ == "__main__":
    main(sys.argv[1])
