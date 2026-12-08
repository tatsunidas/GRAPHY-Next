"""
ROI の内外の置き換え（画素置換）の実機検査に使う合成データを作る。UID は毎回新しい。

    python make-mask-replace-phantom.py <出力フォルダ>

ct/   64×64×20、RescaleIntercept −1024。背景は式 x + 64*y + z − 900（HU）。
      箱（4000 + x%7 HU）はスライス 4〜14（0 始まり）にあり、9 だけ抜く。列は 9 より手前が [10,30)、
      9 より後が [20,40)、行は [10,30)。欠けの OR は 600 画素、形状補間は列 [15,35) の約 400 画素。
ect/  同じ式の Enhanced CT（6 フレーム）。箱はフレーム 1〜4。
ot/   Modality=OT（対象外の確認用）。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

CT = "1.2.840.10008.5.1.4.1.1.2"
ECT = "1.2.840.10008.5.1.4.1.1.2.1"
SC = "1.2.840.10008.5.1.4.1.1.7"
N = 64
out = sys.argv[1]
Y, X = np.mgrid[0:N, 0:N]


def hu(z, box_cols):
    v = X + 64 * Y + z - 900  # 置換値の -1000 と一致する画素を作らない
    if box_cols:
        a, b = box_cols
        box = (X >= a) & (X < b) & (Y >= 10) & (Y < 30)
        v = np.where(box, 4000 + X % 7, v)
    return v


def base(sop_class, name, modality):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    d = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    d.SOPClassUID, d.SOPInstanceUID = sop_class, meta.MediaStorageSOPInstanceUID
    d.PatientID, d.PatientName = "MR-PHANTOM", "Replace^Phantom"
    d.StudyDate, d.StudyTime = "20260101", "090000"
    d.StudyDescription, d.SeriesDescription = "replace phantom", name
    d.Modality, d.SeriesNumber = modality, 1
    d.Rows = d.Columns = N
    d.SamplesPerPixel, d.PhotometricInterpretation = 1, "MONOCHROME2"
    d.BitsAllocated = d.BitsStored = 16
    d.HighBit, d.PixelRepresentation = 15, 0
    d.RescaleSlope, d.RescaleIntercept = 1, -1024
    d.WindowCenter, d.WindowWidth = 1500, 6000
    return d


def store(v):
    return (v + 1024).astype(np.uint16).tobytes()


def single(folder, sop_class, modality, nz):
    os.makedirs(folder, exist_ok=True)
    study, series, frame = generate_uid(), generate_uid(), generate_uid()
    for z in range(nz):
        d = base(sop_class, f"{modality} phantom", modality)
        d.StudyInstanceUID, d.SeriesInstanceUID, d.FrameOfReferenceUID = study, series, frame
        d.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
        d.InstanceNumber = z + 1
        d.ImagePositionPatient = [0, 0, 2.5 * z]
        d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        d.PixelSpacing, d.SliceThickness = [1, 1], 2.5
        cols = None if z < 4 or z > 14 or z == 9 else ((10, 30) if z < 9 else (20, 40))
        d.PixelData = store(hu(z, cols))
        d.save_as(os.path.join(folder, f"{z:02d}.dcm"), enforce_file_format=True)


single(os.path.join(out, "ct"), CT, "CT", 20)
single(os.path.join(out, "ot"), SC, "OT", 6)

os.makedirs(os.path.join(out, "ect"), exist_ok=True)
d = base(ECT, "Enhanced phantom", "CT")
d.StudyInstanceUID, d.SeriesInstanceUID, d.FrameOfReferenceUID = generate_uid(), generate_uid(), generate_uid()
d.ImageType = ["ORIGINAL", "PRIMARY", "VOLUME", "NONE"]
d.InstanceNumber, d.NumberOfFrames = 1, 6
measures, orient, value = Dataset(), Dataset(), Dataset()
measures.PixelSpacing, measures.SliceThickness = [1, 1], 2.5
orient.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
value.RescaleSlope, value.RescaleIntercept, value.RescaleType = 1, -1024, "HU"
shared = Dataset()
shared.PixelMeasuresSequence, shared.PlaneOrientationSequence, shared.PixelValueTransformationSequence = [measures], [orient], [value]
d.SharedFunctionalGroupsSequence = [shared]
frames = []
for z in range(6):
    pos, f = Dataset(), Dataset()
    pos.ImagePositionPatient = [0, 0, 2.5 * z]
    f.PlanePositionSequence = [pos]
    frames.append(f)
d.PerFrameFunctionalGroupsSequence = frames
d.PixelData = b"".join(store(hu(z, (10, 30) if 1 <= z <= 4 else None)) for z in range(6))
d.save_as(os.path.join(out, "ect", "ect.dcm"), enforce_file_format=True)
