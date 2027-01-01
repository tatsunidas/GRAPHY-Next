"""複数フレームの画像のマスクの検査（segFrameCheck.ts）用の合成 DICOM。

フレームごとに塗りの形（位置と大きさ）が違う。画素は塗るべき所だけ明るい。UID は実行のたびに変わる。
  - Enhanced CT（5 フレーム）。フレーム 1 が一番上の面（積み順とフレーム番号が逆）
  - 超音波の動画（4 フレーム。患者座標なし）

使い方:
  python3 -I segFrameSynth.py <出力先>   … enh/・us/ にファイルを作り、期待値を JSON で出す

必要: numpy・pydicom。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import generate_uid

SIDE = 206
EXPLICIT = "1.2.840.10008.1.2.1"
ENHANCED_CT = "1.2.840.10008.5.1.4.1.1.2.1"
US_MF = "1.2.840.10008.5.1.4.1.1.3.1"
SEG_CLASS = "1.2.840.10008.5.1.4.1.1.66.4"


def rect(f):
    """フレーム f（1 始まり）の形。"""
    a = np.zeros((SIDE, SIDE), dtype=np.uint8)
    y, x = 20 + 25 * f, 10 + 30 * f
    a[y : y + 20, x : x + 10 + 6 * f] = 1
    return a


def save(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = EXPLICIT
    ds.file_meta = meta
    ds.save_as(path, enforce_file_format=True)


def base(study, series, sop_class, modality, description, patient):
    ds = Dataset()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.PatientName = "FRAME^CHECK"
    ds.PatientID = patient
    ds.StudyDate = "20260101"
    ds.Modality = modality
    ds.SeriesDescription = description
    ds.SeriesNumber = 1
    ds.InstanceNumber = 1
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.Rows = ds.Columns = SIDE
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    return ds


def one(**kw):
    d = Dataset()
    for k, v in kw.items():
        setattr(d, k, v)
    return Sequence([d])


def enhanced(folder, study, series, for_uid, nf):
    ds = base(study, series, ENHANCED_CT, "CT", "frame check enhanced CT", "FRAMECT")
    ds.FrameOfReferenceUID = for_uid
    ds.NumberOfFrames = nf
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 1
    shared = Dataset()
    shared.PlaneOrientationSequence = one(ImageOrientationPatient=[1, 0, 0, 0, 1, 0])
    shared.PixelMeasuresSequence = one(PixelSpacing=[1, 1], SliceThickness=2)
    shared.PixelValueTransformationSequence = one(RescaleSlope=1, RescaleIntercept=0, RescaleType="HU")
    shared.FrameVOILUTSequence = one(WindowCenter=100, WindowWidth=1000)
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    frames = []
    for f in range(1, nf + 1):
        item = Dataset()
        item.PlanePositionSequence = one(ImagePositionPatient=[0, 0, (nf - f) * 2])
        frames.append(item)
    ds.PerFrameFunctionalGroupsSequence = Sequence(frames)
    ds.PixelData = np.stack([rect(f).astype(np.int16) * 500 for f in range(1, nf + 1)]).tobytes()
    save(ds, os.path.join(folder, "enh.dcm"))
    return ds.SOPInstanceUID


def us(folder, study, series, nf):
    ds = base(study, series, US_MF, "US", "frame check US cine", "FRAMEUS")
    ds.NumberOfFrames = nf
    ds.FrameTime = 100
    ds.FrameIncrementPointer = 0x00181063
    ds.BitsAllocated = ds.BitsStored = 8
    ds.HighBit = 7
    ds.PixelRepresentation = 0
    ds.PixelData = np.stack([rect(f) * 200 for f in range(1, nf + 1)]).astype(np.uint8).tobytes()
    save(ds, os.path.join(folder, "us.dcm"))
    return ds.SOPInstanceUID


def seg(path, study, for_uid, label, sop, sop_class, planes, *, numbers=None, ipps=None, ref=True):
    """planes: フレーム番号の並び（塗りの形）。numbers: 参照フレーム番号（None は書かない）。"""
    ds = base(study, generate_uid(), SEG_CLASS, "SEG", label, "FRAMECT" if sop_class == ENHANCED_CT else "FRAMEUS")
    ds.SeriesNumber = 90
    if for_uid:
        ds.FrameOfReferenceUID = for_uid
    ds.InstanceCreationDate = "20261231"
    ds.InstanceCreationTime = "090000"
    ds.SegmentationType = "BINARY"
    ds.BitsAllocated = ds.BitsStored = 1
    ds.HighBit = 0
    ds.PixelRepresentation = 0
    ds.NumberOfFrames = len(planes)
    ds.SegmentSequence = one(SegmentNumber=1, SegmentLabel=label)
    shared = Dataset()
    if for_uid:
        shared.PlaneOrientationSequence = one(ImageOrientationPatient=[1, 0, 0, 0, 1, 0])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    frames = []
    for i, f in enumerate(planes):
        item = Dataset()
        item.SegmentIdentificationSequence = one(ReferencedSegmentNumber=1)
        if ipps:
            item.PlanePositionSequence = one(ImagePositionPatient=ipps[i])
        if ref:
            src = Dataset()
            src.ReferencedSOPClassUID = sop_class
            src.ReferencedSOPInstanceUID = sop
            if numbers:
                src.ReferencedFrameNumber = numbers[i]
            item.DerivationImageSequence = one(SourceImageSequence=Sequence([src]))
        frames.append(item)
    ds.PerFrameFunctionalGroupsSequence = Sequence(frames)
    data = np.packbits(np.concatenate([rect(f).ravel() for f in planes]), bitorder="little").tobytes()
    ds.PixelData = data + (b"\0" if len(data) % 2 else b"")
    ds["PixelData"].VR = "OB"
    save(ds, path)


def main():
    out = sys.argv[1]
    enh_dir, us_dir, seg_dir = (os.path.join(out, n) for n in ("enh", "us", "seg"))
    for d in (enh_dir, us_dir, seg_dir):
        os.makedirs(d)
    study, series, for_uid, us_study, us_series = (generate_uid() for _ in range(5))
    nf = 5
    sop = enhanced(enh_dir, study, series, for_uid, nf)
    us_sop = us(us_dir, us_study, us_series, 4)
    frames = list(range(1, nf + 1))
    ipps = [[0, 0, (nf - f) * 2] for f in frames]
    paths = {name: os.path.join(seg_dir, f"{name}.dcm") for name in ("numbered", "positionOnly", "unnumbered", "us", "usUnnumbered")}
    seg(paths["numbered"], study, for_uid, "numbered", sop, ENHANCED_CT, frames, numbers=frames, ipps=ipps)
    seg(paths["positionOnly"], study, for_uid, "positionOnly", sop, ENHANCED_CT, frames, ipps=ipps, ref=False)
    seg(paths["unnumbered"], study, for_uid, "unnumbered", sop, ENHANCED_CT, frames, ipps=ipps)
    seg(paths["us"], us_study, None, "us", us_sop, US_MF, [1, 2, 3, 4], numbers=[1, 2, 3, 4])
    seg(paths["usUnnumbered"], us_study, None, "usUnnumbered", us_sop, US_MF, [2])
    print(json.dumps({
        "enh": {"dir": enh_dir, "study": study, "series": series, "sop": sop, "frames": nf},
        "us": {"dir": us_dir, "study": us_study, "series": us_series, "sop": us_sop, "frames": 4},
        "seg": paths,
        # フレーム番号（1 始まり）→ 画素数と左上
        "rects": {f: {"x": 10 + 30 * f, "y": 20 + 25 * f, "w": 10 + 6 * f, "h": 20} for f in frames},
        "side": SIDE,
    }))


if __name__ == "__main__":
    main()
