#!/usr/bin/env python3
"""断面の向き切替（reformatTileCheck.ts）の検査用 DICOM を作る。**実行のたびに UID を新しく振る**
（同じ SOP UID で作り直すと古いメタデータが残って結果が変わらないことがある）。

正解は 3D 形状（患者座標 LPS mm の球）から作る。画像から測る側と同じ仮定では作らない。

  python3 -I reformatGen.py <出力先フォルダ> <manifest.json の出力先>

シリーズ（SeriesDescription）:
  RF-CT      CT 80x64x30。画素 0.7(横)x0.9(縦)mm、スライス間隔 3.0mm。非対称の球 2 個（正解は manifest）。
  RF-VSRAD   Enhanced MR（1 SOP = 1 フレーム）の 3D 撮像。向き・位置は機能グループの中だけ（標準の形）。マーカーは RF-CT と同じ配置。
  RF-VSRAD-TL 同上だが、最上位にも IPP/IOP を持つ。
  RF-ONE     CT 1 枚（断面は作れない）。
  RF-XA      XA マルチフレーム 12 フレーム（空間のスライスではない）。
  RF-CTT     CT 2 時相（時相の軸がある。段 1 では無効）。
  RF-RGB     カラー（RGB）1 枚 ×3（モノクロでない）。
"""
import json
import sys
import time
import uuid
from pathlib import Path

import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian

ROOT = "2.25."


def new_uid() -> str:
    return ROOT + str(uuid.uuid4().int)


COLS, ROWS, NZ = 80, 64, 30
PS_COL, PS_ROW, DZ = 0.7, 0.9, 3.0  # 横・縦・スライス間隔（mm）
X0, Y0 = -28.0, -26.0  # スライス 0 の画素 (0,0) の中心（LPS mm）
# 非対称の球（中心 LPS mm・半径 mm・HU）。どの 1 軸の面にも同時には載らない。
SPHERES = [
    {"name": "S1", "c": [12.0, -8.0, 24.0], "r": 4.0, "hu": 900},
    {"name": "S2", "c": [-14.0, 10.0, 60.0], "r": 3.5, "hu": 500},
]


def build_volume() -> np.ndarray:
    """HU の 3D 配列 [z, row, col]。空気 -1000、中に楕円体の軟部 30HU、その中に球。"""
    z = np.arange(NZ) * DZ
    y = Y0 + np.arange(ROWS) * PS_ROW
    x = X0 + np.arange(COLS) * PS_COL
    Z, Y, X = np.meshgrid(z, y, x, indexing="ij")
    hu = np.full((NZ, ROWS, COLS), -1000.0, dtype=np.float32)
    body = ((X - 0.0) / 26.0) ** 2 + ((Y - 2.0) / 22.0) ** 2 + ((Z - 43.5) / 46.0) ** 2 <= 1.0
    hu[body] = 30.0
    for s in SPHERES:
        cx, cy, cz = s["c"]
        m = (X - cx) ** 2 + (Y - cy) ** 2 + (Z - cz) ** 2 <= s["r"] ** 2
        hu[m] = float(s["hu"])
    return hu


def base_ds(path: Path, sop_class: str, patient: dict, study_uid: str, series_uid: str, series_no: int, desc: str, modality: str) -> FileDataset:
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    sop = new_uid()
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = new_uid()
    ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = sop
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.PatientName = patient["name"]
    ds.PatientID = patient["id"]
    ds.PatientBirthDate = "19700101"
    ds.PatientSex = "O"
    ds.StudyInstanceUID = study_uid
    ds.StudyID = "RF1"
    ds.StudyDate = "20260101"
    ds.StudyTime = "090000"
    ds.AccessionNumber = "RFACC1"
    ds.SeriesInstanceUID = series_uid
    ds.SeriesNumber = series_no
    ds.SeriesDescription = desc
    ds.Modality = modality
    ds.FrameOfReferenceUID = patient["for"]
    return ds


def pixel_module(ds, rows, cols, bits=16, signed=0, photometric="MONOCHROME2", spp=1):
    ds.SamplesPerPixel = spp
    ds.PhotometricInterpretation = photometric
    ds.Rows = rows
    ds.Columns = cols
    ds.BitsAllocated = bits
    ds.BitsStored = bits
    ds.HighBit = bits - 1
    ds.PixelRepresentation = signed
    if spp == 3:
        ds.PlanarConfiguration = 0


def write_ct_series(out: Path, patient, study_uid, series_no, desc, hu: np.ndarray, modality="CT", phases=1):
    series_uid = new_uid()
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    n = hu.shape[0]
    for ph in range(phases):
        for k in range(n):
            ds = base_ds(d / f"{ph:02d}_{k:03d}.dcm", "1.2.840.10008.5.1.4.1.1.2", patient, study_uid, series_uid, series_no, desc, modality)
            pixel_module(ds, ROWS, COLS)
            ds.RescaleSlope = 1
            ds.RescaleIntercept = -1024  # 校正の二重適用を見つけるため、あえて恒等でない値
            ds.PixelSpacing = [PS_ROW, PS_COL]
            ds.SliceThickness = DZ
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [X0, Y0, k * DZ]
            ds.SliceLocation = k * DZ
            ds.InstanceNumber = ph * n + k + 1
            ds.WindowCenter = 40
            ds.WindowWidth = 400
            if phases > 1:
                ds.TemporalPositionIdentifier = ph + 1
                ds.NumberOfTemporalPositions = phases
            ds.PixelData = (hu[k] + 1024).clip(0, 65535).astype("<u2").tobytes()
            ds.save_as(str(d / f"{ph:02d}_{k:03d}.dcm"), enforce_file_format=True)
    return series_uid


def write_vsrad(out: Path, patient, study_uid, series_no, hu: np.ndarray, desc="RF-VSRAD", top_level_geometry=False):
    """Enhanced MR（1 SOP = 1 フレーム）。3D 撮像でスライスが SOP ごとに分かれている形。
    top_level_geometry=False は標準どおり、向き・位置を機能グループの中にだけ持つ（バックエンドの従来経路は最上位しか読まない）。
    True は最上位にも IPP/IOP を持つ（読める形）。"""
    series_uid = new_uid()
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    mr = (hu + 1000.0).clip(0, 4000)  # MR 風の非負の値（信号強度）
    for k in range(hu.shape[0]):
        ds = base_ds(d / f"{k:03d}.dcm", "1.2.840.10008.5.1.4.1.1.4.1", patient, study_uid, series_uid, series_no, desc, "MR")
        pixel_module(ds, ROWS, COLS)
        ds.InstanceNumber = k + 1
        ds.ContentDate = "20260101"
        ds.ContentTime = "090000"
        ds.NumberOfFrames = 1
        ds.ImageType = ["ORIGINAL", "PRIMARY", "M", "NONE"]
        ds.AcquisitionContrast = "T1"
        ds.PixelSpacing = [PS_ROW, PS_COL]
        ds.SliceThickness = DZ
        ds.WindowCenter = 1500
        ds.WindowWidth = 3000
        if top_level_geometry:
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.ImagePositionPatient = [X0, Y0, k * DZ]
        shared = Dataset()
        pm = Dataset()
        pm.PixelSpacing = [PS_ROW, PS_COL]
        pm.SliceThickness = DZ
        shared.PixelMeasuresSequence = Sequence([pm])
        po = Dataset()
        po.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        shared.PlaneOrientationSequence = Sequence([po])
        ds.SharedFunctionalGroupsSequence = Sequence([shared])
        per = Dataset()
        pp = Dataset()
        pp.ImagePositionPatient = [X0, Y0, k * DZ]
        per.PlanePositionSequence = Sequence([pp])
        fc = Dataset()
        fc.InStackPositionNumber = k + 1
        fc.DimensionIndexValues = [1, k + 1]
        per.FrameContentSequence = Sequence([fc])
        ds.PerFrameFunctionalGroupsSequence = Sequence([per])
        ds.PixelData = mr[k].astype("<u2").tobytes()
        ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)
    return series_uid


def write_xa(out: Path, patient, study_uid, series_no):
    series_uid = new_uid()
    desc = "RF-XA"
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    frames = 12
    ds = base_ds(d / "xa.dcm", "1.2.840.10008.5.1.4.1.1.12.1", patient, study_uid, series_uid, series_no, desc, "XA")
    pixel_module(ds, 128, 128, bits=8)
    ds.NumberOfFrames = frames
    ds.InstanceNumber = 1
    ds.FrameTime = 66.7
    ds.ImagerPixelSpacing = [0.3, 0.3]
    ds.PositionerPrimaryAngle = 10
    ds.PositionerSecondaryAngle = 5
    arr = np.zeros((frames, 128, 128), dtype=np.uint8)
    for f in range(frames):
        arr[f, 20 + 5 * f : 30 + 5 * f, 40:90] = 200
    ds.PixelData = arr.tobytes()
    ds.save_as(str(d / "xa.dcm"), enforce_file_format=True)
    return series_uid


def write_rgb(out: Path, patient, study_uid, series_no):
    series_uid = new_uid()
    desc = "RF-RGB"
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    for k in range(3):
        ds = base_ds(d / f"{k}.dcm", "1.2.840.10008.5.1.4.1.1.7", patient, study_uid, series_uid, series_no, desc, "OT")
        pixel_module(ds, 32, 32, bits=8, photometric="RGB", spp=3)
        ds.InstanceNumber = k + 1
        ds.PixelSpacing = [1.0, 1.0]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0, 0, k * 2.0]
        a = np.zeros((32, 32, 3), dtype=np.uint8)
        a[:, :, 0] = 60 * (k + 1)
        ds.PixelData = a.tobytes()
        ds.save_as(str(d / f"{k}.dcm"), enforce_file_format=True)
    return series_uid


def main() -> None:
    out = Path(sys.argv[1])
    manifest_path = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "RFTEST^PLANE", "id": f"RF{int(time.time())}", "for": new_uid()}
    study_uid = new_uid()
    hu = build_volume()
    series = {}
    series["RF-CT"] = write_ct_series(out, patient, study_uid, 1, "RF-CT", hu)
    series["RF-VSRAD"] = write_vsrad(out, patient, study_uid, 2, hu)
    series["RF-VSRAD-TL"] = write_vsrad(out, patient, study_uid, 7, hu, desc="RF-VSRAD-TL", top_level_geometry=True)
    series["RF-ONE"] = write_ct_series(out, patient, study_uid, 3, "RF-ONE", hu[8:9])
    series["RF-XA"] = write_xa(out, patient, study_uid, 4)
    series["RF-CTT"] = write_ct_series(out, patient, study_uid, 5, "RF-CTT", hu[:6], phases=2)
    series["RF-RGB"] = write_rgb(out, patient, study_uid, 6)
    manifest = {
        "patientId": patient["id"],
        "studyUid": study_uid,
        "series": series,
        "grid": {"cols": COLS, "rows": ROWS, "nz": NZ, "psCol": PS_COL, "psRow": PS_ROW, "dz": DZ, "x0": X0, "y0": Y0},
        "spheres": SPHERES,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2))
    print(json.dumps({"series": list(series), "patientId": patient["id"]}))


if __name__ == "__main__":
    main()
