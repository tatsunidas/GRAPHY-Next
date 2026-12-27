"""voiWindowCheck.ts 用の合成 DICOM。UID は毎回新しく生成する（同じ UID で作り直すとアプリ側に古い宣言が残る）。

使い方: python3 -I voiWindowSynth.py <出力ディレクトリ>
  画像は 256×256。左上の 32×32 は最大値の目印（向きの確認用）。勾配は左から右へ大きくなる。
  neg    : CT・符号なし・slope −1・intercept 1000。左 1/3 が格納値 0、中央が 100、右が 1000 → 1000 / 900 / 0。
  sig    : MR・SIGMOID・WC 128 / WW 128。画素 = 列。
  exact  : MR・LINEAR_EXACT・slope 0.000001。画素 = 列×16×slope。WC 0.002 / WW 0.002。
  thr    : MR・1 枚目は左半分 0・右半分 1 で WC 0.5 / WW 1、2 枚目は画素 = 列で WC 128 / WW 256。
  w05    : thr と同じで、1 枚目の幅が 0.5。
  ct mr pet adc : 窓も画面も変わらないことを見る対照（普通の CT・MR・PET・整数の ADC）。
  adclin : 関数の指定がない幅 1 未満の窓（slope 0.000001 の ADC）。
  mpr    : CT・16 枚・画素 = 列・WC 100 / WW 200（関数の指定なし）。
  uni    : CT・8 枚・全画素 100・WC 40 / WW 400（Slicer の一様な値）。
  suv    : PT・1 枚目は全画素 0、2 枚目は画素 = 列×100。窓の指定なし。
  dsa    : XA・8 フレーム。背景は一様で、後半の 4 フレームだけ中央に暗い帯（差分の窓の幅が 1 未満）。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
uids = {}
frame_uid = generate_uid()
N = 256
col = np.arange(N, dtype=np.int64)[None, :].repeat(N, axis=0)


def marked(a, value):
    a = a.copy()
    a[:32, :32] = value
    return a


def write(name, number, modality, slices, slope=None, intercept=None, function=None, sop_class="1.2.840.10008.5.1.4.1.1.4"):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    uids[name] = series
    for z, (stored, wc, ww) in enumerate(slices):
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = sop_class
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{z:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = sop_class
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^VOI"
        ds.PatientID = "SYNTHVOI"
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame_uid
        ds.StudyDate = "20261227"
        ds.StudyDescription = "voi window synth"
        ds.SeriesDescription = f"VOI-{name.upper()}-END"
        ds.Modality = modality
        ds.SeriesNumber = number
        ds.InstanceNumber = z + 1
        ds.Rows = N
        ds.Columns = N
        ds.SamplesPerPixel = 1
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 2.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-128.0, -128.0, float(2 * z)]
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        if slope is not None:
            ds.RescaleSlope = slope
            ds.RescaleIntercept = intercept
        if wc is not None:
            ds.WindowCenter = wc
            ds.WindowWidth = ww
        if function:
            ds.VOILUTFunction = function
        if modality == "PT":
            ds.Units = "BQML"
        ds.PixelData = stored.astype(np.uint16).tobytes()
        ds.save_as(path, enforce_file_format=True)


CT = "1.2.840.10008.5.1.4.1.1.2"
PT = "1.2.840.10008.5.1.4.1.1.128"
bands = np.where(col < 86, 0, np.where(col < 171, 100, 1000))
write("neg", 1, "CT", [(bands, "500", "1000")], slope=-1, intercept=1000, sop_class=CT)
write("sig", 2, "MR", [(marked(col, 255), "128", "128")], function="SIGMOID")
write("exact", 3, "MR", [(marked(col * 16, 4080), "0.002", "0.002")], slope="0.000001", intercept=0, function="LINEAR_EXACT")
half = np.where(col < 128, 0, 1)
for name, number, width in (("thr", 4, "1"), ("w05", 5, "0.5")):
    write(name, number, "MR", [(half, "0.5", width), (marked(col, 255), "128", "256")])
write("ct", 6, "CT", [(marked(col * 8, 2040), "40", "400")], slope=1, intercept=-1024, sop_class=CT)
write("mr", 7, "MR", [(marked(col * 4, 1020), "500", "900")])
write("pet", 8, "PT", [(marked(col * 100, 25500), None, None)], slope="0.5", intercept=0, sop_class=PT)
write("adclin", 9, "MR", [(marked(col * 16, 4080), "0.002", "0.003")], slope="0.000001", intercept=0)
write("adc", 11, "MR", [(marked(col * 12, 3060), "1500", "2800")], slope=1, intercept=0)
write("mpr", 10, "CT", [(marked(col, 255), "100", "200") for _ in range(16)], slope=1, intercept=0, sop_class=CT)
write("uni", 12, "CT", [(np.full((N, N), 100), "40", "400") for _ in range(8)], slope=1, intercept=0, sop_class=CT)
write("suv", 13, "PT", [(np.zeros((N, N), dtype=np.int64), None, None), (marked(col * 100, 25500), None, None)], slope="0.5", intercept=0, sop_class=PT)


def write_xa(name, number, frames):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    sop_class = "1.2.840.10008.5.1.4.1.1.12.1"
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    path = os.path.join(directory, "000.dcm")
    ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = sop
    ds.PatientName = "SYNTH^VOI"
    ds.PatientID = "SYNTHVOI"
    ds.StudyInstanceUID = study
    uids[name] = ds.SeriesInstanceUID = generate_uid()
    ds.StudyDate = "20261227"
    ds.StudyDescription = "voi window synth"
    ds.SeriesDescription = f"VOI-{name.upper()}-END"
    ds.Modality = "XA"
    ds.SeriesNumber = number
    ds.InstanceNumber = 1
    ds.Rows = N
    ds.Columns = N
    ds.NumberOfFrames = len(frames)
    ds.FrameTime = "100"
    ds.FrameIncrementPointer = 0x00181063
    ds.PixelIntensityRelationship = "LIN"
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.WindowCenter = "600"
    ds.WindowWidth = "1200"
    ds.PixelData = np.stack(frames).astype(np.uint16).tobytes()
    ds.save_as(path, enforce_file_format=True)


background = np.full((N, N), 1000)
vessel = background.copy()
vessel[112:144, :] = 600
write_xa("dsa", 14, [background] * 4 + [vessel] * 4)
with open(os.path.join(os.path.dirname(os.path.abspath(out)), "uids.json"), "w") as f:
    json.dump(uids, f)
print("ok")
