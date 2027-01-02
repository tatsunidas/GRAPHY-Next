"""画素の符号の検査（signedPixelCheck.ts）用の合成 DICOM と、出力の読み戻し。

64x64 の 4 象限に決まった格納値を置く。UID は実行のたびに変わる。

使い方:
  python3 -I signedPixelSynth.py synth <出力先> <dcm2dcm のパス>   … シリーズを作り、一覧を JSON で出す
  python3 -I signedPixelSynth.py read <フォルダ>                   … 非圧縮 DICOM の格納値（象限の値）を JSON で出す

必要: numpy・pydicom。JPEG 2000 / HTJ2K / JPEG-LS は imagecodecs（無ければその形式は unmade に理由つきで入る）。
"""
import json
import os
import struct
import subprocess
import sys

import numpy as np
from pydicom import dcmread
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import CTImageStorage, generate_uid

try:
    import imagecodecs
except ImportError:
    imagecodecs = None

H = W = 64
D = 24
EXPLICIT = "1.2.840.10008.1.2.1"
IMPLICIT = "1.2.840.10008.1.2"
RLE = "1.2.840.10008.1.2.5"
J2K = "1.2.840.10008.1.2.4.90"
HTJ2K = "1.2.840.10008.1.2.4.201"
JPEGLS = "1.2.840.10008.1.2.4.80"
JPLL57 = "1.2.840.10008.1.2.4.57"
JPLL = "1.2.840.10008.1.2.4.70"

S8 = [-128, -1, 0, 127]
S7 = [-64, -1, 0, 63]
U8 = [0, 1, 128, 255]
S16 = [-2000, -1, 0, 1000]
S12 = [-2048, -1, 0, 2047]
U16 = [0, 1000, 40000, 65535]

# 名前, 格納値, BitsAllocated, BitsStored, PixelRepresentation, 転送構文, codestream の符号, slope, intercept, 窓を書くか
V = [
    ("s8-native", S8, 8, 8, 1, EXPLICIT, None, 2, -10, True),
    ("s8-implicit", S8, 8, 8, 1, IMPLICIT, None, 2, -10, True),
    ("s8-noscale", S8, 8, 8, 1, EXPLICIT, None, 1, 0, True),
    ("s8-nowindow", S8, 8, 8, 1, EXPLICIT, None, 2, -10, False),
    ("s8-rle", S8, 8, 8, 1, RLE, None, 2, -10, True),
    ("s8bs7-native", S7, 8, 7, 1, EXPLICIT, None, 2, -10, True),
    ("s8bs7-rle", S7, 8, 7, 1, RLE, None, 2, -10, True),
    ("s8-j2k-signed", S8, 8, 8, 1, J2K, True, 2, -10, True),
    ("s8-j2k-unsigned", S8, 8, 8, 1, J2K, False, 2, -10, True),
    ("s8-htj2k-signed", S8, 8, 8, 1, HTJ2K, True, 2, -10, True),
    ("s8-htj2k-unsigned", S8, 8, 8, 1, HTJ2K, False, 2, -10, True),
    ("s16-j2k-unsigned", S16, 16, 16, 1, J2K, False, 1, -10, True),
    ("s16-htj2k-unsigned", S16, 16, 16, 1, HTJ2K, False, 1, -10, True),
    ("s12-j2k-unsigned", S12, 16, 12, 1, J2K, False, 1, -10, True),
    ("u16-j2k-signed", U16, 16, 16, 0, J2K, True, 1, 0, True),
    # 以下は直す前と同じでなければならない対照
    ("u8-native", U8, 8, 8, 0, EXPLICIT, None, 2, -10, True),
    ("u8-rle", U8, 8, 8, 0, RLE, None, 2, -10, True),
    ("u8-j2k", U8, 8, 8, 0, J2K, False, 2, -10, True),
    ("s16ct-native", S16, 16, 16, 1, EXPLICIT, None, 1, -1024, True),
    ("s16ct-rle", S16, 16, 16, 1, RLE, None, 1, -1024, True),
    ("s16ct-j2k", S16, 16, 16, 1, J2K, True, 1, -1024, True),
    ("s8-jpegls", S8, 8, 8, 1, JPEGLS, None, 2, -10, True),
    ("s8-jpegll", S8, 8, 8, 1, JPLL, None, 2, -10, True),
    ("s8-jpegll57", S8, 8, 8, 1, JPLL57, None, 2, -10, True),
    ("s8-jpegll-odd", S8, 8, 8, 1, JPLL, None, 2, -10, True),
    ("s8bs7-jpegll", S7, 8, 7, 1, JPLL, None, 2, -10, True),
    # JPEG Lossless の対照
    ("u8-jpegll", U8, 8, 8, 0, JPLL, None, 2, -10, True),
    ("s16ct-jpegll", S16, 16, 16, 1, JPLL, None, 1, -1024, True),
    ("u16-jpegll", U16, 16, 16, 0, JPLL, None, 1, 0, True),
]
# .57 は imagecodecs で作る（dcm4che 5.35.2 は、符号付き 8 bit を .57 にすると 16 bit 精度の読めないデータを書く）
DCM2DCM = {JPLL: ["--jpll"]}
# 画素数が奇数になる大きさ（象限の中心の位置は 64x64 と同じ）
SIZES = {"s8-jpegll-odd": (63, 65)}


def quadrants(values, h=H, w=W):
    a = np.zeros((h, w), dtype=np.int32)
    a[:32, :32], a[:32, 32:], a[32:, :32], a[32:, 32:] = values
    return a


def cells(a, ba, bs):
    """格納値を、BitsStored 幅の 2 の補数（上位ビットは 0）にした BitsAllocated の配列。"""
    return (a & ((1 << bs) - 1)).astype(np.uint8 if ba == 8 else np.uint16)


def rle_segment(b):
    out = bytearray()
    for i in range(0, len(b), 128):
        chunk = b[i:i + 128]
        out.append(len(chunk) - 1)
        out += chunk
    if len(out) % 2:
        out.append(0x80)
    return bytes(out)


def rle_frame(c):
    raw = c.astype(c.dtype.newbyteorder("<")).tobytes()
    planes = [raw] if c.dtype.itemsize == 1 else [raw[1::2], raw[0::2]]
    segs = [rle_segment(p) for p in planes]
    offsets, pos = [], 64
    for s in segs:
        offsets.append(pos)
        pos += len(s)
    header = struct.pack("<16I", len(segs), *(offsets + [0] * (15 - len(segs))))
    return header + b"".join(segs)


def j2k_frame(c, ts, signed, bs):
    x = c
    if signed:
        x = c.astype(np.int8 if c.dtype.itemsize == 1 else np.int16)
    if ts == HTJ2K:
        b = bytes(imagecodecs.htj2k_encode(x, reversible=True, bitspersample=bs))
    else:
        b = bytes(imagecodecs.jpeg2k_encode(x, codecformat="j2k", reversible=True, bitspersample=bs))
    # SIZ の Ssiz の最上位ビットが、意図した符号の印になっていること
    i = b.find(b"\xff\x4f\xff\x51")
    if i < 0 or bool(b[i + 42] & 0x80) != signed:
        sys.exit(f"codestream の符号の印が意図と違う: signed={signed}")
    return b + (b"\x00" if len(b) % 2 else b"")


def jpegls_frame(c):
    b = bytes(imagecodecs.jpegls_encode(c))
    return b + (b"\x00" if len(b) % 2 else b"")


def jpeg_lossless57_frame(c):
    # 第 1 予測でない選択値（6）にして、.70 と違う経路を通す
    b = bytes(imagecodecs.jpeg8_encode(c, lossless=True, predictor=6))
    i = b.find(b"\xff\xc3")
    if i < 0 or b[i + 4] != 8:
        sys.exit("8 bit の Lossless JPEG にならない")
    return b + (b"\x00" if len(b) % 2 else b"")


def synth(out, dcm2dcm):
    result, unmade = [], {}
    for number, (name, values, ba, bs, pr, ts, cs, slope, icpt, window) in enumerate(V, start=1):
        if (cs is not None or ts in (JPEGLS, JPLL57)) and imagecodecs is None:
            unmade[name] = "imagecodecs が無い"
            continue
        dst = os.path.join(out, name)
        os.makedirs(dst, exist_ok=True)
        study, series, forr = generate_uid(), generate_uid(), generate_uid()
        rows, columns = SIZES.get(name, (H, W))
        c = cells(quadrants(values, rows, columns), ba, bs)
        lo, hi = min(values) * slope + icpt, max(values) * slope + icpt
        failed = None
        frames = []
        for z in range(D):
            sop = generate_uid()
            fm = FileMetaDataset()
            fm.MediaStorageSOPClassUID = CTImageStorage
            fm.MediaStorageSOPInstanceUID = sop
            fm.TransferSyntaxUID = EXPLICIT if ts in DCM2DCM else ts
            d = Dataset()
            d.file_meta = fm
            d.SOPClassUID = CTImageStorage
            d.SOPInstanceUID = sop
            d.PatientName = "SYNTH^SIGNED"
            d.PatientID = f"SP{number:02d}"
            d.StudyInstanceUID = study
            d.SeriesInstanceUID = series
            d.FrameOfReferenceUID = forr
            d.StudyDate = "20260101"
            d.Modality = "CT"
            d.SeriesNumber = number
            d.InstanceNumber = z + 1
            d.SeriesDescription = name
            d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            d.ImagePositionPatient = [0, 0, z]
            frames.append({"sopInstanceUid": sop, "imagePositionPatient": [0, 0, z]})
            d.PixelSpacing = [1, 1]
            d.SliceThickness = 1
            d.Rows, d.Columns = rows, columns
            d.BitsAllocated, d.BitsStored, d.HighBit = ba, bs, bs - 1
            d.SamplesPerPixel = 1
            d.PhotometricInterpretation = "MONOCHROME2"
            d.PixelRepresentation = pr
            d.RescaleSlope, d.RescaleIntercept = slope, icpt
            if window:
                d.WindowCenter = (lo + hi) / 2
                d.WindowWidth = hi - lo
            path = os.path.join(dst, f"{z:03d}.dcm")
            if ts == RLE:
                d.PixelData = encapsulate([rle_frame(c)])
                d["PixelData"].is_undefined_length = True
                d["PixelData"].VR = "OB"
            elif cs is not None or ts in (JPEGLS, JPLL57):
                # JPEG-LS の圧縮データには符号の印が無いので、格納値のビットをそのまま符号化する
                frame = j2k_frame(c, ts, cs, bs) if cs is not None else jpeg_lossless57_frame(c) if ts == JPLL57 else jpegls_frame(c)
                d.PixelData = encapsulate([frame])
                d["PixelData"].is_undefined_length = True
                d["PixelData"].VR = "OB"
            else:
                raw = c.tobytes()
                d.PixelData = raw + b"\x00" * (len(raw) % 2)
                d["PixelData"].VR = "OB" if ba == 8 else "OW"
            if ts in DCM2DCM:
                src = os.path.join(out, f"{name}-src-{z:03d}.dcm")
                d.save_as(src, enforce_file_format=True)
                r = subprocess.run([dcm2dcm, *DCM2DCM[ts], src, path], capture_output=True, text=True)
                os.remove(src)
                if r.returncode != 0 or not os.path.exists(path) or str(dcmread(path).file_meta.TransferSyntaxUID) != ts:
                    failed = f"dcm2dcm で作れない: {(r.stderr or r.stdout).strip()[:200]}"
                    break
            else:
                d.save_as(path, enforce_file_format=True)
        if failed:
            unmade[name] = failed
            continue
        result.append({"name": name, "dir": dst, "studyInstanceUid": study, "seriesInstanceUid": series,
                       "transferSyntax": ts, "stored": values, "slope": slope, "intercept": icpt,
                       "window": window, "rows": rows, "columns": columns,
                       "frameOfReferenceUid": forr, "frames": frames})
    print(json.dumps({"rows": H, "columns": W, "slices": D, "series": result, "unmade": unmade}))


def read(folder):
    out = []
    for root, _, files in os.walk(folder):
        for f in sorted(files):
            d = dcmread(os.path.join(root, f), force=True)
            if "PixelData" not in d:
                continue
            if d.file_meta.TransferSyntaxUID.is_compressed:
                out.append({"compressed": str(d.file_meta.TransferSyntaxUID)})
                continue
            ba, bs = d.BitsAllocated, d.BitsStored
            a = np.frombuffer(d.PixelData, dtype=np.uint8 if ba == 8 else "<u2")[:d.Rows * d.Columns].astype(np.int32)
            a &= (1 << bs) - 1
            if d.PixelRepresentation == 1:
                a[a >= 1 << (bs - 1)] -= 1 << bs
            a = a.reshape(d.Rows, d.Columns)
            out.append({"mask": int(a[2, 2]), "quadrants": [int(a[16, 16]), int(a[16, 48]), int(a[48, 16]), int(a[48, 48])]})
    print(json.dumps(out))


if sys.argv[1] == "synth":
    synth(sys.argv[2], sys.argv[3])
else:
    read(sys.argv[2])
