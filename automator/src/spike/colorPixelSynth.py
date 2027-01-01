"""色の画素の検査（colorPixelCheck.ts）用の合成 DICOM。

4 象限（左上・右上・左下・右下）に決まった色を置く。UID は実行のたびに変わる。

使い方:
  python3 -I colorPixelSynth.py <出力先>   … 例ごとのフォルダを作り、一覧を JSON で出す

必要: numpy・pydicom。JPEG / JPEG-LS / JPEG 2000 の例は imagecodecs（無ければ unmade に理由つきで入る）。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import generate_uid

try:
    import imagecodecs
except ImportError:
    imagecodecs = None

EXPLICIT = "1.2.840.10008.1.2.1"
JPEG_BASE = "1.2.840.10008.1.2.4.50"
JPEG_LS = "1.2.840.10008.1.2.4.80"
J2K = "1.2.840.10008.1.2.4.90"
US_IMAGE = "1.2.840.10008.5.1.4.1.1.6.1"
US_MULTI = "1.2.840.10008.5.1.4.1.1.3.1"

# 赤・緑・青・灰
COLORS = [(230, 40, 40), (40, 180, 70), (50, 90, 230), (128, 128, 128)]


def quad_index(h, w):
    a = np.zeros((h, w), dtype=np.uint8)
    a[: h // 2, w // 2 :] = 1
    a[h // 2 :, : w // 2] = 2
    a[h // 2 :, w // 2 :] = 3
    return a


def rgb_image(h, w):
    return np.array(COLORS, dtype=np.uint8)[quad_index(h, w)]


def to_ybr(rgb):
    """PS3.3 C.7.6.3.1.2 の YBR_FULL の式。"""
    r, g, b = [rgb[..., i].astype(float) for i in range(3)]
    y = 0.299 * r + 0.587 * g + 0.114 * b
    cb = -0.1687 * r - 0.3313 * g + 0.5 * b + 128
    cr = 0.5 * r - 0.4187 * g - 0.0813 * b + 128
    return np.clip(np.rint(np.stack([y, cb, cr], -1)), 0, 255).astype(np.uint8)


def ybr422_bytes(h, w):
    """2 画素ごとに Y1 Y2 Cb Cr。横 2 画素の色は同じ（象限の境は偶数の列に置く）。"""
    ybr = to_ybr(rgb_image(h, w))
    out = np.zeros((h, (w + 1) // 2, 4), dtype=np.uint8)
    for x in range(0, w, 2):
        x2 = min(x + 1, w - 1)
        out[:, x // 2] = np.stack([ybr[:, x, 0], ybr[:, x2, 0], ybr[:, x, 1], ybr[:, x, 2]], -1)
    return out.tobytes()


def base(study, series, number, name, h, w, photometric, ts, frames=1):
    sop = generate_uid()
    cls = US_MULTI if frames > 1 else US_IMAGE
    fm = FileMetaDataset()
    fm.MediaStorageSOPClassUID = cls
    fm.MediaStorageSOPInstanceUID = sop
    fm.TransferSyntaxUID = ts
    d = Dataset()
    d.file_meta = fm
    d.SOPClassUID = cls
    d.SOPInstanceUID = sop
    d.PatientName = "SYNTH^COLOR"
    d.PatientID = f"CP{number:02d}"
    d.StudyInstanceUID = study
    d.SeriesInstanceUID = series
    d.StudyDate = "20260101"
    d.Modality = "US"
    d.SeriesNumber = number
    d.InstanceNumber = 1
    d.SeriesDescription = name
    d.Rows, d.Columns = h, w
    d.PhotometricInterpretation = photometric
    if frames > 1:
        d.NumberOfFrames = frames
        d.FrameTime = "100"
        d.FrameIncrementPointer = 0x00181063
    return d


def pixels(d, spp, bits, data, planar=None):
    d.SamplesPerPixel = spp
    d.BitsAllocated, d.BitsStored, d.HighBit = bits, bits, bits - 1
    d.PixelRepresentation = 0
    if planar is not None:
        d.PlanarConfiguration = planar
    d.PixelData = data + (b"\x00" if len(data) % 2 else b"")
    d["PixelData"].VR = "OB" if bits == 8 else "OW"


def palette(d, entries, width, descriptor_bits, scale16=False, red_zero=False, drop=None, segmented=False):
    """width: 1 エントリのバイト数。scale16: 値を 0..65535 にする。"""
    lut = np.zeros((3, entries), dtype=np.uint16)
    for i, c in enumerate(COLORS):
        lut[:, i] = c
    if red_zero:
        # 赤は全部 0、緑と青だけが 16 bit の全域を使う
        lut[0, :] = 0
    if scale16:
        lut = lut * 257
    for ch, (name, tag) in enumerate([("Red", 0x00281201), ("Green", 0x00281202), ("Blue", 0x00281203)]):
        setattr(d, f"{name}PaletteColorLookupTableDescriptor", [entries, 0, descriptor_bits])
        d[0x00281101 + ch].VR = "US"
        if drop == name:
            continue
        raw = lut[ch].astype(np.uint8 if width == 1 else "<u2").tobytes()
        if len(raw) % 2:
            raw += b"\x00"
        if segmented:
            d.add_new(0x00281221 + ch, "OW", raw)
        else:
            d.add_new(tag, "OW", raw)


def main(out):
    h = w = 64
    cases = []
    unmade = {}

    def emit(name, expect, build, h=h, w=w, frames=1, colors=COLORS):
        number = len(cases) + 1
        dst = os.path.join(out, name)
        os.makedirs(dst, exist_ok=True)
        study, series = generate_uid(), generate_uid()
        try:
            d = build(study, series, number)
        except ImportError as e:
            unmade[name] = str(e)
            return
        d.save_as(os.path.join(dst, "000.dcm"), enforce_file_format=True)
        cases.append({"name": name, "dir": dst, "rows": h, "columns": w, "frames": frames, "expect": expect,
                      "colors": [list(c) for c in colors]})

    def native(name, photometric, data_of, h=h, w=w, planar=0, frames=1, expect="color"):
        def build(st, se, n):
            d = base(st, se, n, name, h, w, photometric, EXPLICIT, frames)
            pixels(d, 3, 8, data_of() * frames, planar)
            return d
        emit(name, expect, build, h, w, frames)

    native("ybr422", "YBR_FULL_422", lambda: ybr422_bytes(64, 64))
    native("ybr422-odd-rows", "YBR_FULL_422", lambda: ybr422_bytes(63, 64), h=63)
    native("ybr422-oblong", "YBR_FULL_422", lambda: ybr422_bytes(48, 80), h=48, w=80)
    native("ybr422-cine", "YBR_FULL_422", lambda: ybr422_bytes(64, 64), frames=4)
    native("ybrfull", "YBR_FULL", lambda: to_ybr(rgb_image(64, 64)).tobytes())
    native("rgb", "RGB", lambda: rgb_image(64, 64).tobytes())
    native("rgb-planar", "RGB", lambda: rgb_image(64, 64).transpose(2, 0, 1).tobytes(), planar=1)
    native("rgb-odd", "RGB", lambda: rgb_image(63, 65).tobytes(), h=63, w=65)

    def pal(name, entries=4, width=2, bits=16, index_bits=8, expect="color", **kw):
        def build(st, se, n):
            d = base(st, se, n, name, 64, 64, "PALETTE COLOR", EXPLICIT)
            idx = quad_index(64, 64).astype(np.uint8 if index_bits == 8 else "<u2")
            pixels(d, 1, index_bits, idx.tobytes())
            palette(d, entries, width, bits, **kw)
            return d
        colors = [(0, g, b) for _, g, b in COLORS] if kw.get("red_zero") else COLORS
        emit(name, expect, build, colors=colors)

    pal("pal8-packed", width=1)
    pal("pal8-packed-odd", entries=5, width=1)
    pal("pal8-packed-d8", width=1, bits=8)
    pal("pal8-in-words", width=2)
    pal("pal8-in-words-d8", width=2, bits=8)
    pal("pal16", width=2, scale16=True)
    pal("pal16-index16", width=2, scale16=True, index_bits=16)
    pal("pal16-red-zero", width=2, scale16=True, red_zero=True)

    def compressed(name, photometric, ts, encode):
        def build(st, se, n):
            if imagecodecs is None:
                raise ImportError("imagecodecs が無い")
            d = base(st, se, n, name, 64, 64, photometric, ts)
            frame = bytes(encode(rgb_image(64, 64)))
            pixels(d, 3, 8, b"", 0)
            d.PixelData = encapsulate([frame + (b"\x00" if len(frame) % 2 else b"")])
            d["PixelData"].is_undefined_length = True
            d["PixelData"].VR = "OB"
            return d
        emit(name, "color", build)

    compressed("jpeg-base-ybr422", "YBR_FULL_422", JPEG_BASE,
               lambda a: imagecodecs.jpeg8_encode(a, level=100, subsampling="422"))
    compressed("jpegls-rgb-tag422", "YBR_FULL_422", JPEG_LS, lambda a: imagecodecs.jpegls_encode(a))
    compressed("j2k-rct", "YBR_RCT", J2K,
               lambda a: imagecodecs.jpeg2k_encode(a, codecformat="j2k", reversible=True, mct=True))

    # ここから、理由を出して画像を出さないもの
    native("bad-422-long", "YBR_FULL_422", lambda: ybr422_bytes(64, 64) + bytes(1808), expect="length")
    native("bad-422-short", "YBR_FULL_422", lambda: ybr422_bytes(64, 64)[:-1024], expect="length")
    native("bad-422-odd-cols", "YBR_FULL_422", lambda: ybr422_bytes(64, 65)[: 64 * 65 * 2], w=65, expect="oddColumns")
    native("bad-partial422", "YBR_PARTIAL_422", lambda: ybr422_bytes(64, 64), expect="unsupported")
    native("bad-rgb-short", "RGB", lambda: rgb_image(64, 64).tobytes()[:-1000], expect="length")
    native("bad-422-cine", "YBR_FULL_422", lambda: ybr422_bytes(64, 64) + bytes(128), frames=3, expect="length")
    pal("bad-pal-length", entries=8, width=2, expect="paletteLength")
    pal("bad-pal-missing", drop="Blue", expect="paletteMissing")
    pal("bad-pal-segmented", segmented=True, expect="paletteSegmented")

    # 同じシリーズに、読める画像と読めない画像が混ざる（前の画像が残って見えないこと）
    def mixed(name, order):
        number = len(cases) + 1
        dst = os.path.join(out, name)
        os.makedirs(dst, exist_ok=True)
        study, series = generate_uid(), generate_uid()
        for i, good in enumerate(order):
            d = base(study, series, number, name, 64, 64, "YBR_FULL_422", EXPLICIT)
            d.InstanceNumber = i + 1
            d.ImagePositionPatient = [0, 0, i]
            d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            data = ybr422_bytes(64, 64)
            pixels(d, 3, 8, data if good else data[:-1024], 0)
            d.save_as(os.path.join(dst, f"{i:03d}.dcm"), enforce_file_format=True)
        cases.append({"name": name, "dir": dst, "rows": 64, "columns": 64, "frames": 1,
                      "expect": "mixed", "good": order, "colors": [list(c) for c in COLORS]})

    mixed("mixed-good-bad", [True, False])
    mixed("mixed-bad-good", [False, True])

    # エントリ数の宣言と表の長さを食い違わせる
    from pydicom import dcmread
    p = os.path.join(out, "bad-pal-length", "000.dcm")
    d = dcmread(p)
    for tag in (0x00281101, 0x00281102, 0x00281103):
        d[tag].value = [11, 0, 16]
    d.save_as(p, enforce_file_format=True)

    print(json.dumps({"cases": cases, "unmade": unmade}))


main(sys.argv[1])
