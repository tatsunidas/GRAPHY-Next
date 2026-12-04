"""四足動物の方位ラベルの検査用データ（毎回 UID を新しく作る）。
同じスタディに CT を 2 本: QZ-QUAD（AnatomicalOrientationType=QUADRUPED）と QZ-NOTAG（タグ無し）。
幾何は同じ（IOP=[1,0,0,0,1,0]、軸位）。画素は非対称の塊（空に見えないように）。
使い方: python3 -I quadrupedGen.py <outDir>"""
import sys
import time
import numpy as np
import pydicom
from pathlib import Path
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

ROWS, COLS, NZ = 64, 64, 16
PS, DZ = 1.0, 2.0


def volume() -> np.ndarray:
    z, y, x = np.mgrid[0:NZ, 0:ROWS, 0:COLS]
    v = np.full((NZ, ROWS, COLS), 40.0)
    v[((x - 20) ** 2 + (y - 40) ** 2 + ((z - 8) * 2) ** 2) < 12 ** 2] = 800.0
    v[((x - 48) ** 2 + (y - 16) ** 2 + ((z - 8) * 2) ** 2) < 6 ** 2] = 300.0
    return v


def write(out: Path, patient, study_uid, no, desc, quad: bool):
    series_uid = generate_uid()
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    hu = volume()
    for k in range(NZ):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
        sop = generate_uid()
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.ImplementationClassUID = generate_uid()
        ds = FileDataset(str(d / f"{k:03d}.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = meta.MediaStorageSOPClassUID
        ds.SOPInstanceUID = sop
        ds.SpecificCharacterSet = "ISO_IR 192"
        ds.PatientName = patient["name"]
        ds.PatientID = patient["id"]
        ds.PatientBirthDate = "20200101"
        ds.PatientSex = "O"
        ds.StudyInstanceUID = study_uid
        ds.StudyID = "QZ1"
        ds.StudyDate = "20260101"
        ds.StudyTime = "090000"
        ds.AccessionNumber = "QZACC1"
        ds.SeriesInstanceUID = series_uid
        ds.SeriesNumber = no
        ds.SeriesDescription = desc
        ds.Modality = "CT"
        ds.FrameOfReferenceUID = patient["for"]
        if quad:
            ds.AnatomicalOrientationType = "QUADRUPED"
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.Rows, ds.Columns = ROWS, COLS
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.PixelSpacing = [PS, PS]
        ds.SliceThickness = DZ
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-32.0, -32.0, k * DZ]
        ds.SliceLocation = k * DZ
        ds.InstanceNumber = k + 1
        ds.WindowCenter = 300
        ds.WindowWidth = 1200
        ds.PixelData = (hu[k] + 1024).clip(0, 65535).astype("<u2").tobytes()
        ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "QZTEST^ANIMAL", "id": f"QZ{int(time.time())}", "for": generate_uid()}
    study = generate_uid()
    write(out, patient, study, 1, "QZ-QUAD", True)
    write(out, patient, study, 2, "QZ-NOTAG", False)


main()
