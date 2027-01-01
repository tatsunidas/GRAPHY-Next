"""複数フレームの画像の焼き込みマスクの検査用の合成 DICOM（核医学の断層。フレームごとの位置は持たない）。

各フレームに、焼き込まれた文字に見立てた白い矩形（全フレーム同じ位置）と、フレーム番号を見分ける
中間の明るさの目印（フレームごとに横へずれる）を描く。UID は実行のたびに変わる。

使い方:
  python -I burnFrameSynth.py <出力先> [short] [burned=YES|NO]   … nm.dcm を作り、期待値を JSON で出す（short は短い SOP。
        burned を指定したときだけ BurnedInAnnotation を書く）
  python -I burnFrameSynth.py <出力先> stack <YES の枚の番号|-1>   … CT の 12 枚（間隔 1mm・全枚の同じ位置に白い矩形）。
        BurnedInAnnotation は、指定した番号（0 始まり）の枚だけ YES、ほかは NO。SOP を位置の順に出す

必要: numpy・pydicom。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import generate_uid

SIDE = 128
FRAMES = 4
TEXT = {"x": 8, "y": 8, "w": 48, "h": 16}
NM_CLASS = "1.2.840.10008.5.1.4.1.1.20"
EXPLICIT = "1.2.840.10008.1.2.1"
CT_CLASS = "1.2.840.10008.5.1.4.1.1.2"
STACK = 12


def uid(short):
    # short: 親 SOP が短いと、backend が切り出すフレームの SOP は「親 SOP.フレーム番号」になる
    return "1.2.3.%d" % int.from_bytes(os.urandom(6), "big") if short else generate_uid()


def main(out, short, burned=None):
    os.makedirs(out, exist_ok=True)
    px = np.full((FRAMES, SIDE, SIDE), 1000, dtype=np.uint16)
    for f in range(FRAMES):
        px[f, TEXT["y"] : TEXT["y"] + TEXT["h"], TEXT["x"] : TEXT["x"] + TEXT["w"]] = 3000
        x = 16 + 28 * f
        px[f, 88:104, x : x + 16] = 2200

    ds = Dataset()
    ds.SOPClassUID = NM_CLASS
    ds.SOPInstanceUID = uid(short)
    ds.StudyInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.FrameOfReferenceUID = generate_uid()
    ds.PatientName = "BURN^FRAME"
    ds.PatientID = "BURNFRAME"
    ds.StudyDate = "20260101"
    ds.Modality = "NM"
    ds.ImageType = ["ORIGINAL", "PRIMARY", "RECON TOMO", "EMISSION"]
    ds.SeriesDescription = "burn mask frame check"
    ds.SeriesNumber = 1
    ds.InstanceNumber = 1
    ds.Rows = ds.Columns = SIDE
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelSpacing = [2, 2]
    ds.SliceThickness = 2
    ds.SpacingBetweenSlices = 2
    ds.WindowCenter = 1800
    ds.WindowWidth = 2400
    ds.NumberOfFrames = FRAMES
    ds.NumberOfSlices = FRAMES
    ds.SliceVector = list(range(1, FRAMES + 1))
    ds.FrameIncrementPointer = 0x00540080
    det = Dataset()
    det.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    det.ImagePositionPatient = [0, 0, 0]
    ds.DetectorInformationSequence = Sequence([det])
    ds.PixelData = px.tobytes()
    if burned:
        ds.BurnedInAnnotation = burned
    save(ds, os.path.join(out, "nm.dcm"))
    print(json.dumps({"sop": ds.SOPInstanceUID, "series": ds.SeriesInstanceUID, "frames": FRAMES, "text": TEXT, "side": SIDE}))


def save(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = EXPLICIT
    ds.file_meta = meta
    ds.save_as(path, enforce_file_format=True)


def stack(out, yes):
    os.makedirs(out, exist_ok=True)
    study, series, frame_of_ref = generate_uid(), generate_uid(), generate_uid()
    sops = []
    for z in range(STACK):
        px = np.full((SIDE, SIDE), 1000, dtype=np.uint16)
        px[TEXT["y"] : TEXT["y"] + TEXT["h"], TEXT["x"] : TEXT["x"] + TEXT["w"]] = 3000
        px[88:104, 56:72] = 2200
        ds = Dataset()
        ds.SOPClassUID = CT_CLASS
        ds.SOPInstanceUID = generate_uid()
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame_of_ref
        ds.PatientName = "BURN^STACK"
        ds.PatientID = "BURNSTACK"
        ds.StudyDate = "20260101"
        ds.Modality = "CT"
        ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
        ds.SeriesDescription = "burn mask stack check"
        ds.SeriesNumber = 2
        ds.InstanceNumber = z + 1
        ds.Rows = ds.Columns = SIDE
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleSlope = 1
        ds.RescaleIntercept = 0
        ds.PixelSpacing = [1, 1]
        ds.SliceThickness = 1
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0, 0, z]
        ds.WindowCenter = 1800
        ds.WindowWidth = 2400
        ds.BurnedInAnnotation = "YES" if z == yes else "NO"
        ds.PixelData = px.tobytes()
        save(ds, os.path.join(out, "ct%02d.dcm" % z))
        sops.append(ds.SOPInstanceUID)
    print(json.dumps({"series": series, "sops": sops, "text": TEXT, "side": SIDE}))


if __name__ == "__main__":
    args = sys.argv[2:]
    if args[:1] == ["stack"]:
        stack(sys.argv[1], int(args[1]))
    else:
        burned = next((a.split("=", 1)[1] for a in args if a.startswith("burned=")), None)
        main(sys.argv[1], "short" in args, burned)
