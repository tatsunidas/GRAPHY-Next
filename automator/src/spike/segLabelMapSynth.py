"""Label Map Segmentation とフレーム単位の圧縮の検査（segLabelMapCheck.ts）用。本体とは別の実装で作り、読み戻す。

Label Map と今の形式は highdicom で作る。フレーム単位の Deflate（1.2.840.10008.1.2.8.1）は Python の zlib
（生の Deflate）で縮める。UID は実行のたびに変わる。

使い方:
  python3 -I segLabelMapSynth.py synth <出力先>          … 例ごとのフォルダ（ct/・seg/）を作り、期待値を JSON で出す
  python3 -I segLabelMapSynth.py decode <SEG ファイル>   … 画素を生のバイトから読み、区域と面の位置ごとの要約を JSON で出す

必要: numpy・pydicom（3 以上）・highdicom（Label Map に対応する版。0.29.1 で確認）。
"""
import hashlib
import json
import os
import sys
import zlib

import numpy as np
from pydicom import dcmread
from pydicom.dataset import Dataset
from pydicom.encaps import encapsulate, generate_frames
from pydicom._uid_dict import UID_dictionary
from pydicom.uid import generate_uid

SIDE = 206
# pydicom の UID の辞書にこの圧縮が無い版では、転送構文として足してから使う（3.0.2 は未収録）
if "1.2.840.10008.1.2.8.1" not in UID_dictionary:
    UID_dictionary["1.2.840.10008.1.2.8.1"] = (
        "Deflated Image Frame Compression", "Transfer Syntax", "", "", "DeflatedImageFrameCompression")
EXPLICIT = "1.2.840.10008.1.2.1"
DEFLATE_FRAME = "1.2.840.10008.1.2.8.1"
CT_CLASS = "1.2.840.10008.5.1.4.1.1.2"


def rect(x0, y0, w, h):
    """矩形と、矩形ごとに違う隅の 1 画素（1 bit のずれでも分かる）。"""
    a = np.zeros((SIDE, SIDE), dtype=np.uint8)
    a[y0 : y0 + h, x0 : x0 + w] = 1
    a[0, x0 % SIDE] = 1
    a[SIDE - 1, SIDE - 1 - y0] = 1
    return a


def planes_of():
    """区域ごと・スライスごとの塗り（重ならない）。区域 2 は 2 枚目だけ。"""
    liver = [rect(20, 20 + 5 * z, 40, 30) for z in range(3)]
    tumor = [rect(100, 100, 20, 31) if z == 1 else np.zeros((SIDE, SIDE), np.uint8) for z in range(3)]
    return [liver, tumor]


def sha(plane):
    return hashlib.sha256(np.ascontiguousarray(plane != 0, dtype=np.uint8).tobytes()).hexdigest()[:16]


def ct_series(folder, union):
    study, series, frame_of_reference = generate_uid(), generate_uid(), generate_uid()
    out = []
    for z in range(3):
        ds = Dataset()
        ds.SOPClassUID, ds.SOPInstanceUID = CT_CLASS, generate_uid()
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame_of_reference
        ds.PatientName, ds.PatientID, ds.PatientBirthDate, ds.PatientSex = "SEG^LABELMAP", "SEGLM", "19700101", "O"
        ds.StudyDate, ds.StudyTime, ds.StudyID, ds.AccessionNumber = "20260101", "090000", "1", "1"
        ds.ReferringPhysicianName = ""
        ds.Modality, ds.SeriesDescription, ds.SeriesNumber, ds.InstanceNumber = "CT", "LM check CT", 1, z + 1
        ds.ImagePositionPatient, ds.ImageOrientationPatient = [0, 0, z * 2], [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing, ds.SliceThickness = [1, 1], 2
        ds.Rows = ds.Columns = SIDE
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit, ds.PixelRepresentation = 15, 1
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        ds.WindowCenter, ds.WindowWidth = 100, 1000
        ds.PixelData = (union[z].astype(np.int16) * 500).tobytes()
        ds.file_meta = meta(ds)
        ds.save_as(os.path.join(folder, f"ct{z}.dcm"), enforce_file_format=True)
        out.append(ds)
    return out


def meta(ds, ts=EXPLICIT):
    from pydicom.dataset import FileMetaDataset

    m = FileMetaDataset()
    m.MediaStorageSOPClassUID, m.MediaStorageSOPInstanceUID, m.TransferSyntaxUID = ds.SOPClassUID, ds.SOPInstanceUID, ts
    return m


def highdicom_seg(sources, seg_type, numbers, names, palette=False):
    import highdicom as hd
    from pydicom.sr.codedict import codes

    stack = planes_of()
    if seg_type == "LABELMAP":
        pixels = np.zeros((3, SIDE, SIDE), dtype=np.uint16 if max(numbers) > 255 else np.uint8)
        for n, planes in zip(numbers, stack):
            for z in range(3):
                pixels[z][planes[z] != 0] = n
    else:
        pixels = np.stack([np.stack([stack[s][z] for s in range(len(numbers))], axis=-1) for z in range(3)])
    descriptions = [
        hd.seg.SegmentDescription(
            segment_number=n, segment_label=name, segmented_property_category=codes.SCT.Tissue,
            segmented_property_type=codes.SCT.Tissue, algorithm_type="MANUAL",
        )
        for n, name in zip(numbers, names)
    ]
    lut = None
    if palette:
        # 区域 1 は赤、区域 2 は青
        lut = hd.PaletteColorLUTTransformation(
            red_lut=hd.PaletteColorLUT(0, np.array([0, 65535, 0], np.uint16), "red"),
            green_lut=hd.PaletteColorLUT(0, np.array([0, 0, 0], np.uint16), "green"),
            blue_lut=hd.PaletteColorLUT(0, np.array([0, 0, 65535], np.uint16), "blue"),
            palette_color_lut_uid=generate_uid(),
        )
    kw = {}
    if palette:
        from PIL import ImageCms

        profile = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
        profile[12:16] = b"scnr"
        kw = {"palette_color_lut_transformation": lut, "icc_profile": bytes(profile)}
    return hd.seg.Segmentation(
        source_images=sources, pixel_array=pixels, segmentation_type=seg_type, segment_descriptions=descriptions,
        series_instance_uid=generate_uid(), series_number=10, sop_instance_uid=generate_uid(), instance_number=1,
        manufacturer="check", manufacturer_model_name="check", software_versions="1", device_serial_number="1",
        omit_empty_frames=False, **kw,
    )


def frames_of(ds):
    """非圧縮の SEG の画素を、生のバイトからフレームごとの配列にする。"""
    n, size = int(ds.NumberOfFrames), ds.Rows * ds.Columns
    raw = np.frombuffer(ds.PixelData, np.uint8)
    if ds.BitsAllocated == 1:
        return np.unpackbits(raw, bitorder="little")[: n * size].reshape(n, ds.Rows, ds.Columns)
    kind = np.uint16 if ds.BitsAllocated == 16 else np.uint8
    return np.frombuffer(ds.PixelData, kind)[: n * size].reshape(n, ds.Rows, ds.Columns)


def deflate_frames(ds):
    """非圧縮の SEG を、フレーム単位の Deflate にする（1 bit はフレームごとに詰め直す）。"""
    out = []
    for frame in frames_of(ds):
        data = np.packbits(frame.ravel(), bitorder="little").tobytes() if ds.BitsAllocated == 1 else frame.tobytes()
        c = zlib.compressobj(9, zlib.DEFLATED, -15)
        packed = c.compress(data) + c.flush()
        out.append(packed + (b"\0" if len(packed) % 2 else b""))
    ds.PixelData = encapsulate(out)
    ds["PixelData"].VR = "OB"
    ds["PixelData"].is_undefined_length = True
    ds.file_meta.TransferSyntaxUID = DEFLATE_FRAME
    return ds


def case(out, name, numbers, names, seg_type="LABELMAP", compressed=False, palette=False):
    root = os.path.join(out, name)
    os.makedirs(os.path.join(root, "ct"))
    os.makedirs(os.path.join(root, "seg"))
    stack = planes_of()
    union = [np.maximum(stack[0][z], stack[1][z]) for z in range(3)]
    sources = ct_series(os.path.join(root, "ct"), union)
    seg = highdicom_seg(sources, seg_type, numbers, names, palette)
    seg.SeriesDescription = name
    if compressed:
        deflate_frames(seg)
    seg.save_as(os.path.join(root, "seg", "seg.dcm"), enforce_file_format=True)
    return {
        "ct": os.path.join(root, "ct"), "seg": os.path.join(root, "seg"), "study": str(sources[0].StudyInstanceUID),
        "ctSeries": str(sources[0].SeriesInstanceUID), "segSeries": str(seg.SeriesInstanceUID),
        "frameOfReference": str(sources[0].FrameOfReferenceUID), "sops": [str(s.SOPInstanceUID) for s in sources],
        "sopClass": str(seg.SOPClassUID), "transferSyntax": str(seg.file_meta.TransferSyntaxUID),
        "bits": int(seg.BitsAllocated), "numbers": numbers, "names": names,
        "pixels": sorted(int(sum(p.sum() for p in planes)) for planes in stack),
        "planes": {f"{n}/{z}": sha(stack[i][z]) for i, n in enumerate(numbers) for z in range(3) if stack[i][z].any()},
    }


def decode(path):
    ds = dcmread(path)
    ts = str(ds.file_meta.TransferSyntaxUID)
    n, size = int(ds.NumberOfFrames), ds.Rows * ds.Columns
    fragments = None
    if ts == DEFLATE_FRAME:
        fragments = list(generate_frames(ds.PixelData, number_of_frames=n))
        frames = []
        for f in fragments:
            d = zlib.decompressobj(-15)
            data = d.decompress(f)
            assert d.eof and len(d.unused_data) <= 1
            if ds.BitsAllocated == 1:
                assert len(data) == (size + 7) // 8, len(data)
                frames.append(np.unpackbits(np.frombuffer(data, np.uint8), bitorder="little")[:size])
            else:
                assert len(data) == size * ds.BitsAllocated // 8, len(data)
                frames.append(np.frombuffer(data, np.uint16 if ds.BitsAllocated == 16 else np.uint8))
        frames = np.stack(frames).reshape(n, ds.Rows, ds.Columns)
    else:
        frames = frames_of(ds)
    planes = {}
    for i, item in enumerate(ds.PerFrameFunctionalGroupsSequence):
        z = round(float(item.PlanePositionSequence[0].ImagePositionPatient[2]) / 2)
        if ds.SegmentationType == "LABELMAP":
            values = [int(v) for v in np.unique(frames[i]) if v]
            for v in values:
                planes[f"{v}/{z}"] = sha(frames[i] == v)
        elif frames[i].any():
            planes[f"{int(item.SegmentIdentificationSequence[0].ReferencedSegmentNumber)}/{z}"] = sha(frames[i])
    return {
        "sopClass": str(ds.SOPClassUID), "transferSyntax": ts, "type": str(ds.SegmentationType),
        "bits": int(ds.BitsAllocated), "frames": n, "planes": planes,
        "fragments": None if fragments is None else len(fragments),
        "segments": [[int(s.SegmentNumber), str(s.SegmentLabel)] for s in ds.SegmentSequence],
        "bytes": os.path.getsize(path),
    }


def synth(out):
    return {
        "lm8": case(out, "lm8", [1, 2], ["liver", "tumor"]),
        "lm16": case(out, "lm16", [300, 513], ["liver", "tumor"]),
        "lmz": case(out, "lmz", [1, 2], ["liver", "tumor"], compressed=True),
        "binz": case(out, "binz", [1, 2], ["liver", "tumor"], seg_type="BINARY", compressed=True),
        "palette": case(out, "palette", [1, 2], ["liver", "tumor"], palette=True),
    }


if __name__ == "__main__":
    print(json.dumps(synth(sys.argv[2]) if sys.argv[1] == "synth" else decode(sys.argv[2])))
