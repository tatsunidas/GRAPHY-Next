"""SEG の取り込みの検査（segImportCheck.ts）用の合成 DICOM。

206×206（画素数が 8 の倍数でない）の CT 3 枚と、並び・参照の書き方の違う SEG を作る。CT は塗りの置き場所だけを
500 にしてあるので、「400 以上の画素数」が塗りの画素数と同じなら、ずれずに当たっている。UID は実行のたびに変わる。

使い方:
  python3 -I segImportSynth.py <出力先>   … 例ごとのフォルダ（ct/・seg/）を作り、期待値を JSON で出す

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
CT_CLASS = "1.2.840.10008.5.1.4.1.1.2"
SEG_CLASS = "1.2.840.10008.5.1.4.1.1.66.4"


def rect(x0, y0, w, h):
    """矩形と、先頭・末尾の画素（1 bit のずれでも分かる）。"""
    a = np.zeros((SIDE, SIDE), dtype=np.uint8)
    a[y0 : y0 + h, x0 : x0 + w] = 1
    a[0, 0] = 1
    a[SIDE - 1, SIDE - 1] = 1
    return a


def save(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = EXPLICIT
    ds.file_meta = meta
    ds.save_as(path, enforce_file_format=True)


def base(study, series, sop_class, modality, description):
    ds = Dataset()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.PatientName = "SEG^CHECK"
    ds.PatientID = "SEGCHECK"
    ds.StudyDate = "20260101"
    ds.Modality = modality
    ds.SeriesDescription = description
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.Rows = ds.Columns = SIDE
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    return ds


def ct(folder, study, series, frame_of_reference, union):
    sops = []
    for z in range(3):
        ds = base(study, series, CT_CLASS, "CT", "SEG check CT")
        ds.FrameOfReferenceUID = frame_of_reference
        ds.InstanceNumber = z + 1
        ds.ImagePositionPatient = [0, 0, z * 2]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing = [1, 1]
        ds.SliceThickness = 2
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 1
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        ds.WindowCenter, ds.WindowWidth = 100, 1000
        ds.PixelData = (union[z].astype(np.int16) * 500).tobytes()
        save(ds, os.path.join(folder, f"ct{z}.dcm"))
        sops.append(ds.SOPInstanceUID)
    return sops


def source(sop):
    s = Dataset()
    s.ReferencedSOPClassUID = CT_CLASS
    s.ReferencedSOPInstanceUID = sop
    d = Dataset()
    d.SourceImageSequence = Sequence([s])
    return d


def position(z, dx=0):
    p = Dataset()
    p.ImagePositionPatient = [dx, 0, z * 2]
    return p


def pack(planes, layout):
    if layout == "bytes":
        return np.stack(planes).tobytes()
    if layout == "aligned":
        return b"".join(np.packbits(p.ravel(), bitorder="little").tobytes() for p in planes)
    return np.packbits(np.concatenate([p.ravel() for p in planes]), bitorder="little").tobytes()


def seg(path, study, series, for_uid, label, clock, planes, zs, *, layout="contiguous", refs=None, shared_ref=None, dx=0, record=True, cut=None):
    ds = base(study, series, SEG_CLASS, "SEG", label)
    ds.FrameOfReferenceUID = for_uid
    ds.InstanceCreationDate = "20261231"
    ds.InstanceCreationTime = clock
    ds.SegmentationType = "BINARY"
    ds.BitsAllocated = ds.BitsStored = 1
    ds.HighBit = 0
    ds.PixelRepresentation = 0
    ds.NumberOfFrames = len(planes)
    item = Dataset()
    item.SegmentNumber = 1
    item.SegmentLabel = label
    ds.SegmentSequence = Sequence([item])
    shared = Dataset()
    orientation = Dataset()
    orientation.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    shared.PlaneOrientationSequence = Sequence([orientation])
    if shared_ref:
        shared.DerivationImageSequence = Sequence([source(shared_ref)])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    frames = []
    for i, z in enumerate(zs):
        f = Dataset()
        ident = Dataset()
        ident.ReferencedSegmentNumber = 1
        f.SegmentIdentificationSequence = Sequence([ident])
        if record:
            f.PlanePositionSequence = Sequence([position(z, dx)])
        if refs:
            f.DerivationImageSequence = Sequence([source(refs[i])])
        frames.append(f)
    ds.PerFrameFunctionalGroupsSequence = Sequence(frames)
    data = pack(planes, layout)
    if cut:
        data = data[:cut]
    ds.PixelData = data + (b"\0" if len(data) % 2 else b"")
    ds["PixelData"].VR = "OB"
    save(ds, path)
    return len(ds.PixelData)


def case(out, name, specs):
    """specs: (label, slices, rect, seg の引数, 取り込めるか)"""
    root = os.path.join(out, name)
    os.makedirs(os.path.join(root, "ct"))
    os.makedirs(os.path.join(root, "seg"))
    study, ct_series, seg_series, for_uid = (generate_uid() for _ in range(4))
    union = [np.zeros((SIDE, SIDE), dtype=np.uint8) for _ in range(3)]
    for _, zs, r, _, ok in specs:
        if ok:
            for z in zs:
                union[z] |= rect(*r)
    sops = ct(os.path.join(root, "ct"), study, ct_series, for_uid, union)
    expected, lengths = {}, {}
    for i, (label, zs, r, kw, ok) in enumerate(specs):
        kw = dict(kw)
        ref = kw.pop("ref", "frame")
        if ref == "frame":
            kw["refs"] = [sops[z] for z in zs]
        elif ref == "shared":
            kw["shared_ref"] = sops[zs[0]]
        elif ref == "other":
            kw["refs"] = [generate_uid() for _ in zs]
        planes = [rect(*r) for _ in zs]
        lengths[label] = seg(os.path.join(root, "seg", f"{i}.dcm"), study, seg_series, for_uid, label, f"0{9 + i // 6}{i % 6}000", planes, zs, **kw)
        if ok:
            expected[label] = int(sum(p.sum() for p in planes))
    return {"ct": os.path.join(root, "ct"), "seg": os.path.join(root, "seg"), "study": study, "ctSeries": ct_series,
            "frameOfReference": for_uid, "sops": sops, "expected": expected, "lengths": lengths}


def main():
    out = sys.argv[1]
    cases = {
        "two": case(out, "two", [
            ("liver", [0, 1, 2], (20, 20, 40, 30), {"layout": "aligned"}, True),
            ("tumor", [1], (100, 100, 20, 30), {"ref": "shared"}, True),
        ]),
        "mixed": case(out, "mixed", [
            ("good", [0, 2], (70, 150, 20, 20), {"layout": "bytes"}, True),
            ("short", [0, 1, 2], (20, 20, 40, 30), {"cut": 10000}, False),
            ("other-series", [1], (100, 20, 20, 20), {"ref": "other"}, False),
            ("no-record", [1], (130, 20, 20, 20), {"ref": None, "record": False}, False),
            ("shifted", [1], (160, 20, 20, 20), {"dx": 3}, False),
        ]),
        "pad": case(out, "pad", [("padded", [0], (40, 90, 50, 10), {}, True)]),
        "export": case(out, "export", []),
    }
    print(json.dumps(cases))


if __name__ == "__main__":
    main()
