#!/usr/bin/env python3
"""脳出血プラグイン（vis-ich-ct）の検査用に、頭部を模した合成 CT を作る。患者情報は含まない。

頭蓋・脳・脳室の中に、血腫（ICH）・脳室内の血液（IVH）・血腫周囲の低吸収（PHE）を患者座標（LPS・mm）で置き、
--tilt でガントリーを傾けた撮り方にする。病変は**患者の右**（x < 0）に置くので、左右の取り違えが分かる。

これは経路・向き・体積の検算用で、モデルの精度を測るデータではない。

使い方: python make-ich-phantom.py <出力先> [--tilt 15] [--slices 30]
"""

import argparse
import json
import os

import numpy as np
import pydicom
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

N, PIXEL, DZ = 192, 1.1, 5.0
AIR, SKULL, BRAIN, CSF, ICH, IVH, PHE = -1000, 1000, 32, 6, 68, 58, 21


def ellipsoid(p, center, radii):
    return np.sum(((p - np.array(center)) / np.array(radii)) ** 2, axis=-1) <= 1.0


def tissue(p):
    """患者座標 p[..., 3] の HU と、ラベル（0 背景・1 ICH・2 IVH・3 PHE）。頭の中心が原点。"""
    hu = np.full(p.shape[:-1], AIR, np.float32)
    lab = np.zeros(p.shape[:-1], np.uint8)
    hu[ellipsoid(p, (0, 0, 0), (78, 95, 80))] = SKULL
    brain = ellipsoid(p, (0, 0, 0), (71, 88, 73))
    hu[brain] = BRAIN
    vent_r = ellipsoid(p, (-10, -5, 8), (7, 30, 11))
    vent_l = ellipsoid(p, (10, -5, 8), (7, 30, 11))
    hu[vent_r | vent_l] = CSF
    edema = ellipsoid(p, (-32, 2, 4), (24, 29, 22)) & brain & ~(vent_r | vent_l)
    blood = ellipsoid(p, (-32, 2, 4), (17, 22, 16)) & brain & ~(vent_r | vent_l)
    ivh = vent_r & (p[..., 1] > 2)
    hu[edema] = PHE
    lab[edema] = 3
    hu[blood] = ICH
    lab[blood] = 1
    hu[ivh] = IVH
    lab[ivh] = 2
    return hu, lab


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--tilt", type=float, default=0.0, help="ガントリーの傾き（度）")
    ap.add_argument("--slices", type=int, default=20)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rng = np.random.default_rng(20261229)
    t = np.radians(a.tilt)
    row = np.array([1.0, 0.0, 0.0])
    col = np.array([0.0, np.cos(t), -np.sin(t)])
    normal = np.cross(row, col)
    z0 = -DZ * (a.slices - 1) / 2
    # 傾けると面内で頭が流れる。真ん中のスライスで頭が中央に来るように置く
    base = -(N - 1) / 2 * PIXEL * (row + col)
    study, series, frame = generate_uid(), generate_uid(), generate_uid()
    volumes = np.zeros(4)
    voxel_ml = PIXEL * PIXEL * DZ / 1000.0  # DZ は法線方向の間隔
    ii, jj = np.meshgrid(np.arange(N), np.arange(N))
    for k in range(a.slices):
        z = z0 + k * DZ
        ipp = base + np.array([0.0, 0.0, z / normal[2]])
        p = ipp + ii[..., None] * row * PIXEL + jj[..., None] * col * PIXEL
        hu, lab = tissue(p)
        volumes += np.bincount(lab.ravel(), minlength=4)
        noisy = np.where(hu > AIR, hu + rng.normal(0, 3.0, hu.shape), hu)
        ds = pydicom.Dataset()
        ds.file_meta = pydicom.dataset.FileMetaDataset()
        ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds.file_meta.MediaStorageSOPClassUID = CTImageStorage
        ds.file_meta.MediaStorageSOPInstanceUID = generate_uid()
        ds.SOPClassUID = CTImageStorage
        ds.SOPInstanceUID = ds.file_meta.MediaStorageSOPInstanceUID
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
        ds.PatientName, ds.PatientID = "PHANTOM^ICH", "ICHPHANTOM"
        ds.StudyDate, ds.StudyTime = "20261229", "120000"
        ds.Modality = "CT"
        ds.BodyPartExamined = "HEAD"
        ds.SeriesDescription = f"ICH phantom tilt {a.tilt:g}"
        ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
        ds.PatientPosition = "HFS"
        ds.SeriesNumber, ds.InstanceNumber = 1, k + 1
        ds.GantryDetectorTilt = f"{-a.tilt:g}"
        ds.Rows = ds.Columns = N
        ds.PixelSpacing = [PIXEL, PIXEL]
        ds.SliceThickness = DZ
        ds.ImageOrientationPatient = [f"{v:.8f}" for v in np.concatenate([row, col])]
        ds.ImagePositionPatient = [f"{v:.5f}" for v in ipp]
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 1
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        ds.WindowCenter, ds.WindowWidth = 40, 80
        ds.PixelData = np.rint(noisy).astype(np.int16).tobytes()
        ds.save_as(os.path.join(a.out, f"{k + 1:03d}.dcm"), enforce_file_format=True)
    truth = {"tiltDeg": a.tilt, "seriesInstanceUid": series, "studyInstanceUid": study,
             "volumeMl": {n: float(volumes[i] * voxel_ml) for i, n in ((1, "ICH"), (2, "IVH"), (3, "PHE"))},
             "lesionSide": "right (LPS x < 0)"}
    with open(os.path.join(a.out, "..", os.path.basename(os.path.normpath(a.out)) + ".truth.json"), "w") as f:
        json.dump(truth, f, indent=2)
    print(json.dumps(truth))


if __name__ == "__main__":
    main()
