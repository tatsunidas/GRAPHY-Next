"""enhancedValueCheck.ts 用の合成 DICOM（値の変換と窓が機能グループにある Enhanced 画像）。UID は毎回新しい。

使い方: python3 -I enhancedValueSynth.py <出力ディレクトリ>
  画素は一様な背景と、中央の四角（辺が画像の半分）。truth.json に、フレームごとの中央・背景の真値、窓、単位を書く。
  shared   : Enhanced CT・4 フレーム。値の変換と窓は共有の機能グループだけ。
  perframe : Enhanced CT・4 フレーム。値の変換と窓はフレームごと（フレームで違う）。
  both     : Enhanced CT・4 フレーム。根と共有の両方にある（根を使う）。
  single   : Enhanced CT・1 フレームのファイルが 4 枚。共有だけ。
  mr       : Enhanced MR・4 フレーム。傾きと切片が小数で、値が 32767 を超える。共有だけ。
  mixed    : Enhanced MR・4 フレーム。フレームで単位（Rescale Type）が違う。
  plain    : 普通の CT・4 枚（対照）。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
N = 128
Z = 4
STEP = 5.0
CT = "1.2.840.10008.5.1.4.1.1.2"
ECT = "1.2.840.10008.5.1.4.1.1.2.1"
EMR = "1.2.840.10008.5.1.4.1.1.4.1"
study = generate_uid()
truth = {}


def one(**kw):
    d = Dataset()
    for k, v in kw.items():
        setattr(d, k, v)
    return d


def square(center, background, dtype):
    a = np.full((N, N), background, dtype)
    a[N // 4 : N * 3 // 4, N // 4 : N * 3 // 4] = center
    return a


def base(path, sop_class, modality, series, number, name, for_uid, signed):
    sop = generate_uid()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(path, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = sop
    ds.Modality = modality
    ds.PatientName = "SYNTH^ENHANCED"
    ds.PatientID = "SYNTHENH"
    ds.StudyInstanceUID = study
    ds.StudyDate = "20261229"
    ds.SeriesInstanceUID = series
    ds.SeriesDescription = f"EV-{name.upper()}-END"
    ds.FrameOfReferenceUID = for_uid
    ds.InstanceNumber = number
    ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL", "NONE"]
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.Rows = N
    ds.Columns = N
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 1 if signed else 0
    ds.BurnedInAnnotation = "NO"
    return ds


def pvt(spec):
    slope, intercept, unit = spec
    d = one(RescaleSlope=slope, RescaleIntercept=intercept)
    d.RescaleType = unit if unit else "US"
    return Sequence([d])


def voi(window):
    return Sequence([one(WindowCenter=window[0], WindowWidth=window[1])])


def enhanced(name, sop_class, modality, frames, signed, shared_only, root=None, files=1):
    """frames: 値の変換 (slope, intercept, unit)・窓 (中心, 幅)・中央と背景の格納値の組のリスト。"""
    directory = os.path.join(out, name)
    os.makedirs(directory, exist_ok=True)
    series = generate_uid()
    for_uid = generate_uid()
    dtype = np.int16 if signed else np.uint16
    per_file = len(frames) // files
    sops = []
    for f in range(files):
        chunk = frames[f * per_file : (f + 1) * per_file]
        path = os.path.join(directory, f"{f:03d}.dcm")
        ds = base(path, sop_class, modality, series, f + 1, name, for_uid, signed)
        ds.NumberOfFrames = len(chunk)
        sops.append(ds.SOPInstanceUID)
        shared = one(
            PlaneOrientationSequence=Sequence([one(ImageOrientationPatient=[1, 0, 0, 0, 1, 0])]),
            PixelMeasuresSequence=Sequence([one(PixelSpacing=[1, 1], SliceThickness=STEP)]),
        )
        if shared_only:
            shared.PixelValueTransformationSequence = pvt(chunk[0]["rescale"])
            shared.FrameVOILUTSequence = voi(chunk[0]["window"])
        ds.SharedFunctionalGroupsSequence = Sequence([shared])
        items = []
        pixels = []
        for i, fr in enumerate(chunk):
            z = f * per_file + i
            item = one(
                PlanePositionSequence=Sequence([one(ImagePositionPatient=[0, 0, z * STEP])]),
                FrameContentSequence=Sequence([one(StackID="1", InStackPositionNumber=z + 1)]),
            )
            if not shared_only:
                item.PixelValueTransformationSequence = pvt(fr["rescale"])
                item.FrameVOILUTSequence = voi(fr["window"])
            items.append(item)
            pixels.append(square(fr["center"], fr["background"], dtype))
        ds.PerFrameFunctionalGroupsSequence = Sequence(items)
        if root:
            ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = root["rescale"]
            ds.WindowCenter, ds.WindowWidth = root["window"]
        ds.PixelData = np.stack(pixels).tobytes()
        ds.save_as(path, enforce_file_format=True)

    rows = []
    for fr in frames:
        slope, intercept, unit = root["rescale"] if root else fr["rescale"]
        window = root["window"] if root else fr["window"]
        rows.append(
            {
                "center": fr["center"] * slope + intercept,
                "background": fr["background"] * slope + intercept,
                "window": list(window),
                "unit": unit,
            }
        )
    truth[name] = {"series": series, "study": study, "frames": rows, "sops": sops}


def fr(rescale, window, center, background):
    return {"rescale": rescale, "window": window, "center": center, "background": background}


enhanced("shared", ECT, "CT", [fr((1, -1024, "HU"), (40, 400), 1064 + 10 * z, 24) for z in range(Z)], False, True)

# 中央の真値は 40, 60, 80, 100。背景は -1000。
PF = [(1, -1024), (2, -2048), (0.5, -500), (1, -1000)]
enhanced(
    "perframe",
    ECT,
    "CT",
    [
        fr((s, i, "HU"), (40 + 20 * z, 400 + 100 * z), round((40 + 20 * z - i) / s), round((-1000 - i) / s))
        for z, (s, i) in enumerate(PF)
    ],
    True,
    False,
)

enhanced(
    "both",
    ECT,
    "CT",
    [fr((2, 0, "HU"), (999, 999), 1040 + 10 * z, 0) for z in range(Z)],
    False,
    True,
    root={"rescale": (1, -1000, "HU"), "window": (50, 350)},
)

enhanced("single", ECT, "CT", [fr((1, -1024, "HU"), (40, 400), 1064 + 10 * z, 24) for z in range(Z)], False, True, files=Z)

enhanced("mr", EMR, "MR", [fr((2.5, 0.25, ""), (75000, 160000), 60000 - 1000 * z, 100) for z in range(Z)], False, True)

enhanced(
    "mixed",
    EMR,
    "MR",
    [fr((1, 0, "MGML" if z < 2 else "MS"), (500, 1000), 500 + z, 100) for z in range(Z)],
    False,
    False,
)

# 対照: 普通の CT
directory = os.path.join(out, "plain")
os.makedirs(directory, exist_ok=True)
series = generate_uid()
for_uid = generate_uid()
rows = []
for z in range(Z):
    path = os.path.join(directory, f"{z:03d}.dcm")
    ds = base(path, CT, "CT", series, z + 1, "plain", for_uid, True)
    ds.ImagePositionPatient = [0, 0, z * STEP]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1, 1]
    ds.SliceThickness = STEP
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1024
    ds.WindowCenter = 40
    ds.WindowWidth = 400
    ds.PixelData = square(1064 + 10 * z, 24, np.int16).tobytes()
    ds.save_as(path, enforce_file_format=True)
    rows.append({"center": 40 + 10 * z, "background": -1000, "window": [40, 400], "unit": "HU"})
truth["plain"] = {"series": series, "study": study, "frames": rows, "sops": []}

with open(os.path.join(out, "truth.json"), "w", encoding="utf-8") as f:
    json.dump(truth, f)
