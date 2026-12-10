#!/usr/bin/env python3
"""造影 CT 風の合成ボリューム（DICOM）を作る。患者情報を含まず、UID は毎回新しい。3D の「骨を除く」の実アプリ検査用。

形（患者座標 LPS・mm、ボリュームの中心が原点）。値はファントムの設定値で、臨床の値ではない。
  椎体        z 軸の円柱（皮質 3 mm の殻 + 髄質。髄質の値は造影した内腔の範囲）
  大動脈      椎体の左右の片側に一部で接する太い管
  細い血管    椎体の反対側に触れる管
  骨の輪      xy 面のトーラスと、その穴を通る血管
  石灰化      骨に触れない小球
各物体は符号付き距離で定義し、値は「下の値 + (物体の値 − 下の値)·Φ(−d/σ_psf)」で上塗りする
（縁が厳密に誤差関数になるので、縁の幅の解析解が設定値だけから出る）。最後に種固定の正規雑音を足す。

向きは IOP が単位行列・IPP が z 方向に等間隔（LPS）。

使い方:
  python3 make-bone-cta-phantom.py <DICOM の出力フォルダ> <真値の出力フォルダ> [--variant sharp|wide] [--png 向き確認の画像]
  sharp = 皮質 1200 HU・σ_psf 0.64 mm ／ wide = 皮質 700 HU・σ_psf 1.2 mm（縁が広く、広げる距離が画素間隔を超える）
真値（DICOM とは別のフォルダ）: truth.json（設定）と labels.raw（uint8、並びは z-major・DICOM のボクセル順）
  ビット: 1 椎体 / 2 大動脈の内腔 / 4 石灰化 / 8 骨の輪 / 16 輪を通る血管 / 32 細い血管 / 64 椎体と骨の輪から 4 mm より遠い
"""
import argparse
import json
import math
import os

import numpy as np
import pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

DIMS = (140, 56, 80)  # nx, ny, nz
SPACING = (0.7, 0.7, 1.0)
VARIANTS = {"sharp": {"bone": 1200.0, "sigma": 0.64}, "wide": {"bone": 700.0, "sigma": 1.2}}
BG, LUMEN, MARROW, CALC, NOISE_SD, SEED = 40.0, 350.0, 345.0, 900.0, 15.0, 12345


def phi(x):
    return 0.5 * (1.0 + np.vectorize(math.erf)(x / math.sqrt(2.0)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("truth")
    ap.add_argument("--variant", choices=sorted(VARIANTS), default="sharp")
    ap.add_argument("--png", help="冠状断（y=0）と横断（z=0）を描いた PNG の出力先")
    a = ap.parse_args()
    v = VARIANTS[a.variant]
    nx, ny, nz = DIMS
    sx, sy, sz = SPACING
    origin = (-(nx - 1) / 2 * sx, -(ny - 1) / 2 * sy, -(nz - 1) / 2 * sz)
    xs = origin[0] + np.arange(nx) * sx
    ys = origin[1] + np.arange(ny) * sy
    zs = origin[2] + np.arange(nz) * sz
    z, y, x = np.meshgrid(zs, ys, xs, indexing="ij")

    def cylinder(cx, cy, r, half):
        qx = np.hypot(x - cx, y - cy) - r
        qy = np.abs(z) - half
        return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0)

    vertebra = cylinder(-14, 0, 12, 30)
    marrow = cylinder(-14, 0, 9, 27)
    aorta = np.hypot(x - 9.5, y) - 12.5
    thin = np.hypot(x + 28, y) - 2.5
    ring = np.hypot(np.hypot(x - 36, y) - 8, z - 20) - 2
    ring_vessel = np.hypot(x - 36, y) - 3
    calc = np.sqrt((x + 40) ** 2 + y ** 2 + z ** 2) - 3

    hu = np.full(x.shape, BG)
    for value, d in ((LUMEN, aorta), (LUMEN, thin), (LUMEN, ring_vessel), (v["bone"], vertebra), (MARROW, marrow), (v["bone"], ring), (CALC, calc)):
        hu = hu + (value - hu) * phi(-d / v["sigma"])
    hu = hu + np.random.default_rng(SEED).normal(0.0, NOISE_SD, hu.shape)

    labels = np.zeros(x.shape, np.uint8)
    for bit, inside in (
        (1, vertebra <= 0),
        (2, (aorta < 0) & (vertebra > 0)),
        (4, calc <= 0),
        (8, ring <= 0),
        (16, ring_vessel < 0),
        (32, (thin < 0) & (vertebra > 0)),
        (64, (vertebra > 4) & (ring > 4)),
    ):
        labels[inside] |= bit

    # 向きの検算: IOP は単位ベクトルで直交、IPP は法線方向に等間隔。
    row, col = np.array([1.0, 0, 0]), np.array([0, 1.0, 0])
    normal = np.cross(row, col)
    assert abs(np.linalg.norm(row) - 1) < 1e-12 and abs(np.linalg.norm(col) - 1) < 1e-12 and abs(row @ col) < 1e-12
    ipps = np.array([[origin[0], origin[1], zs[k]] for k in range(nz)])
    steps = np.diff(ipps, axis=0)
    assert np.allclose(steps @ normal, sz) and np.allclose(np.linalg.norm(steps, axis=1), sz)

    os.makedirs(a.out, exist_ok=True)
    os.makedirs(a.truth, exist_ok=True)
    study_uid, series_uid, for_uid = generate_uid(), generate_uid(), generate_uid()
    stored = np.clip(np.rint(hu + 1024), 0, 65535).astype("<u2")
    for k in range(nz):
        sop = generate_uid()
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.ImplementationClassUID = generate_uid()
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SpecificCharacterSet = "ISO_IR 192"
        ds.SOPClassUID = meta.MediaStorageSOPClassUID
        ds.SOPInstanceUID = sop
        ds.PatientName = "PHANTOM^BONECTA"
        ds.PatientID = f"PH-BONE-{a.variant}"
        ds.StudyInstanceUID = study_uid
        ds.StudyDate = "20261210"
        ds.StudyDescription = "Digital bone and vessel phantom"
        ds.SeriesInstanceUID = series_uid
        ds.SeriesNumber = 1
        ds.SeriesDescription = f"Bone CTA {a.variant}"
        ds.Modality = "CT"
        ds.ImageType = ["DERIVED", "SECONDARY", "AXIAL"]
        ds.FrameOfReferenceUID = for_uid
        ds.InstanceNumber = k + 1
        ds.Rows, ds.Columns = ny, nx
        ds.PixelSpacing = [sy, sx]
        ds.SliceThickness = sz
        ds.SpacingBetweenSlices = sz
        ds.ImageOrientationPatient = [float(c) for c in (*row, *col)]
        ds.ImagePositionPatient = [round(float(c), 4) for c in ipps[k]]
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 16
        ds.HighBit = 15
        ds.PixelRepresentation = 0
        ds.RescaleIntercept = -1024
        ds.RescaleSlope = 1
        ds.RescaleType = "HU"
        ds.WindowCenter = 300
        ds.WindowWidth = 600
        ds.PixelData = stored[k].tobytes()
        ds.save_as(os.path.join(a.out, f"z{k + 1:03d}.dcm"), enforce_file_format=True)

    labels.tofile(os.path.join(a.truth, "labels.raw"))
    with open(os.path.join(a.truth, "truth.json"), "w", encoding="utf-8") as f:
        json.dump(
            {"dims": DIMS, "spacing": SPACING, "origin": origin, "variant": a.variant, "bg": BG, "lumen": LUMEN,
             "bone": v["bone"], "sigmaPsf": v["sigma"], "noiseSd": NOISE_SD, "aortaCenter": [9.5, 0.0]},
            f,
        )

    if a.png:
        from PIL import Image

        def window(img):
            return np.clip((img - 0) / 1000 * 255, 0, 255).astype(np.uint8)

        # 冠状断は頭（S）を上に、患者の左（L）を画面の右に。横断は前（A）を上に。
        coronal = window(hu[::-1, ny // 2, :])
        axial = window(hu[nz // 2, :, :])
        pic = lambda arr, w, h: Image.fromarray(arr).resize((int(w * 6), int(h * 6)), Image.NEAREST)
        c = pic(coronal, nx * sx, nz * sz)
        t = pic(axial, nx * sx, ny * sy)
        sheet = Image.new("L", (c.width, c.height + 10 + t.height), 255)
        sheet.paste(c, (0, 0))
        sheet.paste(t, (0, c.height + 10))
        sheet.save(a.png)
    print("ok", a.out)


if __name__ == "__main__":
    main()
