"""格子の違う SEG の取り込みの検査（segRegridCheck.ts）用の合成 DICOM。

CT 3 枚と、向き・行列数・画素間隔の違う SEG を 1 件ずつ、例ごとのフォルダに作る。塗りの形は、面内の 8 方位の
どれでも元と重ならない非対称の形で、スライスごとに位置が違う。正解（表示中の格子の画素番号）を JSON で出す。
UID は実行のたびに変わる。位置だけがずれた例（shift-*）は、正解の塗りはそのままで、SEG の格子の原点を表示中の
画素の整数個（または半画素）だけ右・下へずらす。そろえたときの量（右・下の画素数）も JSON に出す。

`--volume` は 3D の検査（seg3dRegridCheck.ts）用で、CT を 24 枚にし、塗りを斜めに進む円い断面の管にする。画素値は
塗り 500・他 100 で、左下の 1 画素だけ -1000（体積の切り取りで消える値）にして、切り取った画素が値の変化で分かるようにする。

使い方:
  python3 -I segRegridSynth.py <出力先> [--volume]

必要: numpy・pydicom。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import generate_uid

EXPLICIT = "1.2.840.10008.1.2.1"
CT_CLASS = "1.2.840.10008.5.1.4.1.1.2"
SEG_CLASS = "1.2.840.10008.5.1.4.1.1.66.4"
SLICES = 3
VOLUME = False


def save(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = EXPLICIT
    ds.file_meta = meta
    ds.save_as(path, enforce_file_format=True)


def base(study, series, sop_class, modality, description, rows, cols):
    ds = Dataset()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.PatientName = "REGRID^CHECK"
    ds.PatientID = "REGRIDCHECK"
    ds.StudyDate = "20260101"
    ds.Modality = modality
    ds.SeriesDescription = description
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.Rows, ds.Columns = rows, cols
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    return ds


def shape(rows, cols, z, scale=1):
    """非対称の形（縦の棒・上の長い腕・中の短い腕・1 画素の点）。scale 画素の升目にそろう。"""
    a = np.zeros((rows // scale, cols // scale), dtype=np.uint8)
    if VOLUME:
        r, c = np.mgrid[0 : rows // scale, 0 : cols // scale] * scale + (scale - 1) / 2
        a[(c - (25 + z)) ** 2 + (r - 35) ** 2 <= 36] = 1
        return np.repeat(np.repeat(a, scale, 0), scale, 1)
    x, y = (16 + 8 * z) // scale, (12 + 4 * z) // scale
    a[y : y + 40 // scale, x : x + 6 // scale] = 1
    a[y : y + 6 // scale, x : x + 30 // scale] = 1
    a[y + 16 // scale : y + 22 // scale, x : x + 18 // scale] = 1
    a[y + 44 // scale, x + 34 // scale] = 1
    return np.repeat(np.repeat(a, scale, 0), scale, 1)


def ct(folder, study, series, for_uid, rows, cols, spacing, truth):
    sops = []
    for z in range(SLICES):
        ds = base(study, series, CT_CLASS, "CT", "regrid CT", rows, cols)
        ds.FrameOfReferenceUID = for_uid
        ds.InstanceNumber = z + 1
        ds.ImagePositionPatient = [0, 0, z * 2]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing = list(spacing)
        ds.SliceThickness = 2
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 1
        ds.RescaleIntercept = 0
        ds.RescaleSlope = 1
        ds.WindowCenter = 250
        ds.WindowWidth = 600
        pixels = truth[z].astype(np.int16) * 500
        if VOLUME:
            pixels = truth[z].astype(np.int16) * 400 + 100
            pixels[rows - 1, 0] = -1000
        ds.PixelData = pixels.tobytes()
        save(ds, os.path.join(folder, f"{z}.dcm"))
        sops.append(ds.SOPInstanceUID)
    return sops


# 面内の 8 方位: SEG の行方向（列が増える向き）と列方向（行が増える向き）を、患者座標の x・y で表す。
ORIENTATIONS = {
    "identity": ((1, 0), (0, 1)),
    "rot90": ((0, -1), (1, 0)),
    "rot180": ((-1, 0), (0, -1)),
    "rot270": ((0, 1), (-1, 0)),
    "flip-lr": ((-1, 0), (0, 1)),
    "flip-ud": ((1, 0), (0, -1)),
    "transpose": ((0, 1), (1, 0)),
    "antitranspose": ((0, -1), (-1, 0)),
}


def footprint_origin(x_dir, y_dir, rows, cols, spacing):
    """表示中の格子と同じ範囲を覆う向き違いの格子の、原点（mm）。"""
    w, h = (cols - 1) * spacing[1], (rows - 1) * spacing[0]
    return [w if x_dir[0] < 0 or y_dir[0] < 0 else 0.0, h if x_dir[1] < 0 or y_dir[1] < 0 else 0.0]


def sample(truth, origin, x_dir, y_dir, seg_rows, seg_cols, seg_spacing, spacing):
    """SEG の各画素の中心が入る、表示中の画素の値。外は 0。"""
    r, c = np.mgrid[0:seg_rows, 0:seg_cols]
    px = origin[0] + c * seg_spacing[1] * x_dir[0] + r * seg_spacing[0] * y_dir[0]
    py = origin[1] + c * seg_spacing[1] * x_dir[1] + r * seg_spacing[0] * y_dir[1]
    ix = np.floor(px / spacing[1] + 0.5 + 1e-9).astype(int)
    iy = np.floor(py / spacing[0] + 0.5 + 1e-9).astype(int)
    inside = (ix >= 0) & (iy >= 0) & (ix < truth.shape[1]) & (iy < truth.shape[0])
    out = np.zeros((seg_rows, seg_cols), dtype=np.uint8)
    out[inside] = truth[iy[inside], ix[inside]]
    return out


def seg(path, study, series, for_uid, label, planes, ipps, iop, spacing, refs):
    rows, cols = planes[0].shape
    ds = base(study, series, SEG_CLASS, "SEG", label, rows, cols)
    ds.FrameOfReferenceUID = for_uid
    ds.InstanceCreationDate = "20261231"
    ds.InstanceCreationTime = "090000"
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
    orientation.ImageOrientationPatient = [round(float(v), 8) for v in iop]
    shared.PlaneOrientationSequence = Sequence([orientation])
    measures = Dataset()
    measures.PixelSpacing = list(spacing)
    measures.SliceThickness = 2
    shared.PixelMeasuresSequence = Sequence([measures])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    frames = []
    for i, ipp in enumerate(ipps):
        f = Dataset()
        ident = Dataset()
        ident.ReferencedSegmentNumber = 1
        f.SegmentIdentificationSequence = Sequence([ident])
        position = Dataset()
        position.ImagePositionPatient = [round(float(v), 6) for v in ipp]
        f.PlanePositionSequence = Sequence([position])
        if refs:
            source = Dataset()
            source.ReferencedSOPClassUID = CT_CLASS
            source.ReferencedSOPInstanceUID = refs[i]
            derivation = Dataset()
            derivation.SourceImageSequence = Sequence([source])
            f.DerivationImageSequence = Sequence([derivation])
        frames.append(f)
    ds.PerFrameFunctionalGroupsSequence = Sequence(frames)
    data = np.packbits(np.concatenate([p.ravel() for p in planes]), bitorder="little").tobytes()
    ds.PixelData = data + (b"\0" if len(data) % 2 else b"")
    ds["PixelData"].VR = "OB"
    save(ds, path)


def case(out, name, *, rows=128, cols=128, spacing=(1, 1), orientation="identity", seg_size=None, seg_spacing=None,
         origin=None, x_y=None, scale=1, corner=False, order=None, other_for=False, refs=True, expect="import", notice=True,
         shift=None):
    root = os.path.join(out, name)
    os.makedirs(os.path.join(root, "ct"))
    os.makedirs(os.path.join(root, "seg"))
    study, ct_series, seg_series, for_uid = (generate_uid() for _ in range(4))
    truth = [shape(rows, cols, z, scale) for z in range(SLICES)]
    sops = ct(os.path.join(root, "ct"), study, ct_series, for_uid, rows, cols, spacing, truth)
    x_dir, y_dir = x_y or ORIENTATIONS[orientation]
    order = range(SLICES) if order is None else order
    turned = x_dir[0] == 0
    seg_spacing = seg_spacing or ((spacing[1], spacing[0]) if turned else spacing)
    sr, sc = seg_size or ((cols, rows) if turned else (rows, cols))
    org = origin if origin is not None else footprint_origin(x_dir, y_dir, rows, cols, spacing)
    if shift:
        org = [org[0] + shift[0] * spacing[1], org[1] + shift[1] * spacing[0]]
    planes = [sample(truth[z], org, x_dir, y_dir, sr, sc, seg_spacing, spacing) for z in order]
    if expect != "import":
        # 断る例は、塗りが空だと「塗りが無い」になって理由を確かめられない
        planes = [p if p.any() else shape(sr, sc, 0) for p in planes]
    if corner:
        for p in planes:
            p[-1, -1] = 1
    iop = [x_dir[0], x_dir[1], 0, y_dir[0], y_dir[1], 0]
    seg(os.path.join(root, "seg", "seg.dcm"), study, seg_series, generate_uid() if other_for else for_uid, name, planes,
        [[org[0], org[1], z * 2] for z in order], iop, seg_spacing, [sops[z] for z in order] if refs else None)
    return {"name": name, "ct": os.path.join(root, "ct"), "seg": os.path.join(root, "seg"), "expect": expect,
            "notice": notice, "size": [cols, rows], "segSize": [sc, sr], "shift": shift,
            "truth": [np.flatnonzero(t).tolist() for t in truth]}


def main():
    global SLICES, VOLUME
    out = sys.argv[1]
    VOLUME = "--volume" in sys.argv[2:]
    if VOLUME:
        SLICES = 24
    s = np.sin(np.pi / 6)
    c = np.cos(np.pi / 6)
    cases = [case(out, "identity", notice=False)]
    cases += [case(out, k, orientation=k) for k in ORIENTATIONS if k != "identity"]
    cases += [
        case(out, "rect-rot90", rows=96, cols=128, orientation="rot90"),
        case(out, "aniso-rot90", rows=96, cols=128, spacing=(2, 1), orientation="rot90"),
        case(out, "reverse-order", order=range(SLICES - 1, -1, -1), notice=False),
        case(out, "rot180-position-only", orientation="rot180", refs=False),
        case(out, "half-size", seg_size=(64, 64), seg_spacing=(2, 2), origin=[0.5, 0.5], scale=2),
        case(out, "double-size", seg_size=(256, 256), seg_spacing=(0.5, 0.5), origin=[0.0, 0.0]),
        case(out, "cropped", seg_size=(80, 80), origin=[8.0, 8.0]),
        case(out, "oblique", x_y=((c, s), (-s, c)), origin=[0.0, 0.0], expect="oblique"),
        case(out, "shifted-rot180", orientation="rot180", origin=[130.5, 127.0], expect="notInteger"),
        case(out, "shifted-half-pixel", seg_size=(80, 80), origin=[8.5, 8.0], expect="notInteger"),
        case(out, "shift-whole", shift=(12, 3)),
        case(out, "shift-negative", shift=(-4, -2)),
        case(out, "shift-aniso", rows=96, cols=128, spacing=(2, 1), shift=(5, 3)),
        case(out, "shift-rot180", orientation="rot180", shift=(12, 3)),
        case(out, "shift-half", shift=(0.5, 0), expect="notInteger"),
        case(out, "shift-other-space", shift=(12, 3), other_for=True, expect="shiftOtherSpace"),
        case(out, "shift-outside", shift=(12, 3), corner=True, expect="outside"),
        case(out, "other-space-rot90", orientation="rot90", other_for=True, expect="otherSpace"),
        case(out, "other-space-half", seg_size=(64, 64), seg_spacing=(2, 2), origin=[0.5, 0.5], scale=2, other_for=True, expect="otherSpace"),
        case(out, "outside", seg_size=(128, 128), seg_spacing=(2, 2), origin=[0.5, 0.5], corner=True, expect="outside"),
    ]
    # 画素間隔だけが違う例: 行列数は同じで、半分の間隔（左上の 1/4 の範囲を細かく覆う）。正解は覆う範囲の中だけ
    fine = case(out, "spacing-only", seg_size=(128, 128), seg_spacing=(0.5, 0.5), origin=[0.0, 0.0])
    fine["truth"] = [[i for i in t if i % 128 <= 63 and i // 128 <= 63] for t in fine["truth"]]
    cases.append(fine)
    print(json.dumps(cases))


if __name__ == "__main__":
    main()
