"""modalityLutCheck.ts 用の合成 DICOM。UID は毎回新しく生成する。

使い方: python3 -I modalityLutSynth.py <出力ディレクトリ>
  格納値の勾配は左から右へ 列×5。中央の四角は一定の 600（LUT の出力は 20000）。左上の四角は 1200（上へ向きを確かめる目印）。
  表（Modality LUT）: 項目数 1000・先頭に写す値 100・出力 = (格納値 − 100)×40（範囲外は 0 と 39960）。
  lut     : CR・表・単位 OD・窓 20000/40000。
  nowin   : lut の窓なし。
  plain   : lut の表の無い複製（対照）。
  xa      : lut と同じ画素・表の XA（表は当てない）。
  both    : 表と Rescale（傾き 2・切片 10）の両方（Rescale を使う）。
  nodata  : 表の LUT Data が無い。
  signed  : 符号つき。格納値 列×5−640。表の先頭に写す値 −500・項目数 1000・出力 = 位置×40。
  lut8    : 8 bit の詰めた表（項目数 256・先頭 0・出力 = 255 − 入力）。
  ct      : 普通の CT（傾き 1・切片 −1024。対照）。
  vol     : 16 枚の三次元シリーズ（OT）・表・単位 MGML。
  neg8    : 8 bit の CT・切片 −100。先頭・中央・末尾は負の値が無く、ほかは左の四角が −100。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
study = generate_uid()
uids = {}
CR = "1.2.840.10008.5.1.4.1.1.1"
XA = "1.2.840.10008.5.1.4.1.1.12.1"
CT = "1.2.840.10008.5.1.4.1.1.2"
SC = "1.2.840.10008.5.1.4.1.1.7"


def gradient(n):
    col = np.arange(n)[None, :].repeat(n, axis=0)
    a = col * 5
    a[n // 4 : n * 3 // 4, n // 4 : n * 3 // 4] = 600
    a[n // 16 : n // 8, n // 16 : n // 8] = 1200
    return a


def table(first, values, unit, vr_first="US", bits=16, data=True):
    item = Dataset()
    item.add_new(0x00283002, vr_first, [len(values) % 65536, first, bits])
    item.ModalityLUTType = unit
    if data:
        if bits == 8:
            item.add_new(0x00283006, "OW", np.asarray(values, np.uint8).tobytes())
        else:
            item.add_new(0x00283006, "OW", np.asarray(values, np.uint16).tobytes())
    return item


OUTPUT = np.arange(1000) * 40


def write(name, number, sop_class, modality, slices, lut=None, window=None, rescale=None, signed=False, bits=16):
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    uids[name] = {"study": study, "series": series}
    frame = generate_uid()
    for z, stored in enumerate(slices):
        n = stored.shape[0]
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = sop_class
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        path = os.path.join(directory, f"{z:03d}.dcm")
        ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID = sop_class
        ds.SOPInstanceUID = sop
        ds.PatientName = "SYNTH^MLUT"
        ds.PatientID = "SYNTHMLUT"
        ds.StudyInstanceUID = study
        ds.SeriesInstanceUID = series
        ds.FrameOfReferenceUID = frame
        ds.StudyDate = "20261227"
        ds.StudyDescription = "modality lut synth"
        ds.SeriesDescription = f"ML-{name.upper()}-END"
        ds.Modality = modality
        ds.SeriesNumber = number
        ds.InstanceNumber = z + 1
        ds.SamplesPerPixel = 1
        ds.Rows = n
        ds.Columns = n
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 2.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [-n / 2, -n / 2, float(2 * z)]
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = bits
        ds.BitsStored = bits
        ds.HighBit = bits - 1
        ds.PixelRepresentation = 1 if signed else 0
        if lut is not None:
            ds.ModalityLUTSequence = Sequence([lut])
        if window:
            ds.WindowCenter = window[0]
            ds.WindowWidth = window[1]
        if rescale:
            ds.RescaleSlope = rescale[0]
            ds.RescaleIntercept = rescale[1]
        dtype = np.uint8 if bits == 8 else (np.int16 if signed else np.uint16)
        ds.PixelData = stored.astype(dtype).tobytes()
        ds.save_as(path, enforce_file_format=True)


g = gradient(256)
win = ("20000", "40000")
write("lut", 1, CR, "CR", [g], lut=table(100, OUTPUT, "OD"), window=win)
write("nowin", 2, CR, "CR", [g], lut=table(100, OUTPUT, "OD"))
write("plain", 3, CR, "CR", [g], window=("600", "1200"))
write("xa", 4, XA, "XA", [g], lut=table(100, OUTPUT, "OD"), window=("600", "1200"))
write("both", 5, CR, "CR", [g], lut=table(100, OUTPUT, "OD"), window=("1200", "2400"), rescale=("2", "10"))
write("nodata", 6, CR, "CR", [g], lut=table(100, OUTPUT, "OD", data=False), window=("600", "1200"))
write("signed", 7, CR, "CR", [g - 640], lut=table(-500, OUTPUT, "US", vr_first="SS"), window=win, signed=True)
write("lut8", 8, CR, "CR", [np.minimum(gradient(256) // 5, 255)], lut=table(0, 255 - np.arange(256), "US", bits=8), window=("128", "256"), bits=8)
write("ct", 9, CT, "CT", [g + 700] * 4, rescale=("1", "-1024"), window=("40", "400"))
write("vol", 10, SC, "OT", [gradient(128)] * 16, lut=table(100, OUTPUT, "MGML"), window=win)


def neg(z):
    a = np.full((128, 128), 150)
    a[32:96, 48:96] = 200
    if z not in (0, 8, 15):
        a[48:80, 8:40] = 0
    return a


write("neg8", 11, CT, "CT", [neg(z) for z in range(16)], rescale=("1", "-100"), window=("0", "400"), bits=8)
import json

with open(os.path.join(out, "uids.json"), "w") as f:
    json.dump(uids, f)
print("ok")
