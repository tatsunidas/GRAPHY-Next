"""時相のあるシリーズの塗りの検査（segPhaseCheck.ts）用の合成 DICOM。

4D の CT（3 時相 × 4 枚、TemporalPositionIdentifier 1..3）と、時相が 1 つの CT（4 枚）を作る。
画素は時相ごとに違う値（100・200・300 HU）。UID は実行のたびに変わる。

使い方:
  python3 -I segPhaseSynth.py <出力先>   … 4d/・3d/ にファイルを作り、情報を JSON で出す
  python3 -I segPhaseSynth.py strip <SEG> <出力>  … SEG から参照元と時相の番号を除き、位置だけの SEG にする

必要: numpy・pydicom。
"""
import json
import os
import sys

import numpy as np
from pydicom import dcmread
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import generate_uid

SIDE = 128
NZ = 4
CT = "1.2.840.10008.5.1.4.1.1.2"


def series(folder, patient, study, series_uid, for_uid, phases, number):
    os.makedirs(folder)
    sops = []
    for t in range(phases):
        row = []
        for z in range(NZ):
            ds = Dataset()
            ds.SOPClassUID = CT
            ds.SOPInstanceUID = generate_uid()
            ds.StudyInstanceUID = study
            ds.SeriesInstanceUID = series_uid
            ds.FrameOfReferenceUID = for_uid
            ds.PatientName = "PHASE^CHECK"
            ds.PatientID = patient
            ds.StudyDate = "20260101"
            ds.Modality = "CT"
            ds.SeriesDescription = f"phase check {phases}"
            ds.SeriesNumber = number
            ds.InstanceNumber = t * NZ + z + 1
            if phases > 1:
                ds.TemporalPositionIdentifier = t + 1
                ds.NumberOfTemporalPositions = phases
            ds.ImagePositionPatient = [0, 0, z * 5]
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.PixelSpacing = [1, 1]
            ds.SliceThickness = 5
            ds.Rows = ds.Columns = SIDE
            ds.SamplesPerPixel = 1
            ds.PhotometricInterpretation = "MONOCHROME2"
            ds.BitsAllocated = ds.BitsStored = 16
            ds.HighBit = 15
            ds.PixelRepresentation = 1
            ds.RescaleIntercept = 0
            ds.RescaleSlope = 1
            ds.WindowCenter = 200
            ds.WindowWidth = 600
            a = np.zeros((SIDE, SIDE), dtype=np.int16)
            a[16:112, 16:112] = 100 * (t + 1)
            ds.PixelData = a.tobytes()
            meta = FileMetaDataset()
            meta.MediaStorageSOPClassUID = CT
            meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
            meta.TransferSyntaxUID = "1.2.840.10008.1.2.1"
            ds.file_meta = meta
            ds.save_as(os.path.join(folder, f"t{t + 1}z{z + 1}.dcm"), enforce_file_format=True)
            row.append(ds.SOPInstanceUID)
        sops.append(row)
    return {"dir": folder, "patient": patient, "study": study, "series": series_uid, "for": for_uid, "sops": sops}


def strip(src, dst):
    ds = dcmread(src)
    for item in ds.PerFrameFunctionalGroupsSequence:
        if "DerivationImageSequence" in item:
            del item.DerivationImageSequence
        content = item.FrameContentSequence[0]
        if "TemporalPositionIndex" in content:
            del content.TemporalPositionIndex
    for keyword in ("ReferencedSeriesSequence", "SourceImageSequence"):
        if keyword in ds:
            delattr(ds, keyword)
    ds.SOPInstanceUID = ds.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.SeriesDescription = "position only"
    ds.save_as(dst, enforce_file_format=True)


def main():
    if sys.argv[1] == "strip":
        strip(sys.argv[2], sys.argv[3])
        return
    out = sys.argv[1]
    u = lambda: generate_uid()
    print(json.dumps({
        "d4": series(os.path.join(out, "4d"), "PHASE4D", u(), u(), u(), 3, 1),
        "d3": series(os.path.join(out, "3d"), "PHASE3D", u(), u(), u(), 1, 2),
        "side": SIDE,
        "nz": NZ,
    }))


if __name__ == "__main__":
    main()
