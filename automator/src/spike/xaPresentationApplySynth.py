"""xaPresentationApplyCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I xaPresentationApplySynth.py <出力ディレクトリ>
  XA 2 シリーズ（A・B、8 フレーム、256×256、画素 = 列の番号。左上の 32×32 だけ 255。WC 128 / WW 256）。
  A を参照する表示状態:
    win    : 窓 80/100。
    sig    : 窓 128/64・SIGMOID。
    lut    : 表だけ（12 bit・256 項目・出力 = 4095 × (入力/255)^2）。
    orient : 窓 128/256・反転・90 度・左右反転。
    rot    : 窓 128/256・90 度。  flip : 左右反転。  orient270 : 270 度・左右反転。
    mask   : XA/XRF の表示状態。マスク 1 フレーム目・窓 128/64 SIGMOID・反転。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
study = generate_uid()
N, F = 256, 8
XA = "1.2.840.10008.5.1.4.1.1.12.1"
GSPS = "1.2.840.10008.5.1.4.1.1.11.1"
XA_GSPS = "1.2.840.10008.5.1.4.1.1.11.5"


def new(name, sop_class, modality, series_uid, number, desc):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(os.path.join(out, name), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName = "SYNTH^PRAPPLY"
    ds.PatientID = "SYNTHPRAPPLY"
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series_uid
    ds.StudyDate = ds.SeriesDate = "20261227"
    ds.StudyTime = "090000"
    ds.Modality = modality
    ds.SeriesNumber = number
    ds.InstanceNumber = 1
    ds.SeriesDescription = desc
    return ds


pixels = np.arange(N, dtype=np.uint16)[None, :].repeat(N, axis=0)
pixels[:32, :32] = 255
table = np.round(4095 * (np.arange(N) / 255.0) ** 2).astype(np.uint16)


def lut():
    item = Dataset()
    entry = Dataset()
    entry.add_new(0x00283002, "US", [N, 0, 12])
    entry.add_new(0x00283006, "OW", table.tobytes())
    item.VOILUTSequence = Sequence([entry])
    return item


xa_series = {}
xa_sop = {}
for number, name in ((1, "A"), (2, "B")):
    series = generate_uid()
    ds = new(f"xa{name}.dcm", XA, "XA", series, number, f"PRA-XA{name}-END")
    ds.Rows = ds.Columns = N
    ds.NumberOfFrames = F
    ds.FrameIncrementPointer = 0x00181063
    ds.FrameTime = "100"
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelIntensityRelationship = "LIN"
    ds.ImagerPixelSpacing = [0.3, 0.3]
    ds.WindowCenter, ds.WindowWidth = 128, 256
    # 2 フレーム目から横の帯（造影に当たる差）を入れる。1 フレーム目はマスク。
    frames = np.stack([pixels] * F)
    frames[1:, 140:150, 40:216] //= 2
    ds.PixelData = frames.tobytes()
    if name == "B":
        # B は lut の表示状態と同じ表を画像にも持つ（画面の描き方の基準にする）。窓があるので既定は窓。
        ds.VOILUTSequence = lut().VOILUTSequence
    ds.save_as(ds.filename, enforce_file_format=True)
    xa_series[name] = series
    xa_sop[name] = ds.SOPInstanceUID

pr_series = generate_uid()
uids = {}


def pr(key, number, voi, sop_class=GSPS, invert=False, rotation=0, flip=False, mask=False):
    ds = new(f"pr_{key}.dcm", sop_class, "PR", pr_series, 3, "PRA-PR-END")
    ds.InstanceNumber = number
    ref = Dataset()
    ref.ReferencedSOPClassUID = XA
    ref.ReferencedSOPInstanceUID = xa_sop["A"]
    rs = Dataset()
    rs.SeriesInstanceUID = xa_series["A"]
    rs.ReferencedImageSequence = Sequence([ref])
    ds.ReferencedSeriesSequence = Sequence([rs])
    ds.SoftcopyVOILUTSequence = Sequence([voi])
    area = Dataset()
    area.DisplayedAreaTopLeftHandCorner = [1, 1]
    area.DisplayedAreaBottomRightHandCorner = [N, N]
    area.PresentationSizeMode = "SCALE TO FIT"
    ds.DisplayedAreaSelectionSequence = Sequence([area])
    ds.PresentationLUTShape = "INVERSE" if invert else "IDENTITY"
    ds.ImageRotation = rotation
    ds.ImageHorizontalFlip = "Y" if flip else "N"
    if mask:
        m = Dataset()
        m.MaskOperation = "AVG_SUB"
        m.MaskFrameNumbers = 1
        m.MaskSubPixelShift = [0.0, 0.0]
        ds.MaskSubtractionSequence = Sequence([m])
    ds.ContentLabel = key.upper()
    ds.ContentDescription = key
    ds.PresentationCreationDate, ds.PresentationCreationTime = "20261227", "090000"
    ds.ContentCreatorName = "SYNTH"
    ds.save_as(ds.filename, enforce_file_format=True)
    uids[key] = ds.SOPInstanceUID


def window(c, w, fn=None):
    item = Dataset()
    item.WindowCenter, item.WindowWidth = c, w
    if fn:
        item.VOILUTFunction = fn
    return item


pr("win", 1, window(80, 100))
pr("sig", 2, window(128, 64, "SIGMOID"))
pr("lut", 3, lut())
pr("orient", 4, window(128, 256), invert=True, rotation=90, flip=True)
pr("rot", 6, window(128, 256), rotation=90)
pr("flip", 7, window(128, 256), flip=True)
pr("orient270", 8, window(128, 256), rotation=270, flip=True)
pr("mask", 5, window(128, 64, "SIGMOID"), sop_class=XA_GSPS, mask=True, invert=True)
print(json.dumps({"study": study, "series": xa_series, "pr": uids}))
