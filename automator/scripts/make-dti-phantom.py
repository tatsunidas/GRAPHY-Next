#!/usr/bin/env python3
"""合成の拡散テンソル（DTI）ファントム（DICOM）を作る。患者情報を含まない。DTI プラグインの実アプリ検査で使う。

物体は**患者座標（LPS・mm）で定義**し、撮像面の格子の各ボクセル中心で標本化する（軸位でも斜めでも同じ物体）。
  - 本体: 楕円体、等方（D = 0.8e-3 mm²/s、FA = 0）
  - 束 A: x 軸（左右）に沿う円柱
  - 束 B: (1,1,0)/√2 に沿う円柱（斜め 45°。x か y の符号を取り違えると主方向が 90° ずれる）
  - 束 C: x–z 面の半円弧（接線に x と z の成分があり、位置で符号の組が変わる。z の取り違えを検出する）
  束のテンソルは固有値 (1.7, 0.3, 0.3)e-3 mm²/s、主軸 = 束の向き。部分容積は作らない（真値が厳密になる）。

信号は S = S0·exp(−b·gᵀDg)。b=0 を 1 本と b=1000 を 30 方向。方向 g は**患者座標の単位ベクトル**で、
標準の DiffusionGradientOrientation (0018,9089)、b 値は DiffusionBValue (0018,9087) に書く。
1 シリーズに全ボリュームを入れる（InstanceNumber は通し番号）。

使い方:
  python3 make-dti-phantom.py <出力フォルダ> [--orientation axial|oblique] [--acq-per-volume] [--noise 0] [--flip-gx] [--patient-id PH-DTI-AX]
出力: <出力フォルダ>/dwi/v00_z00.dcm …、<出力フォルダ>/truth.json、<出力フォルダ>/bvals.txt・bvecs_lps.txt
"""
import argparse
import json
import math
import os

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

NX = NY = 64
NZ = 32
PS = 2.5  # mm（等方）
S0 = 20000.0
B = 1000.0
NDIR = 30
D_ISO = 0.8e-3
L1, L23 = 1.7e-3, 0.3e-3
BODY_SEMI = (70.0, 70.0, 35.0)
A_CENTER, A_HALF, A_R = (0.0, -40.0, -10.0), 50.0, 7.0
B_CENTER, B_HALF, B_R = (0.0, 15.0, 12.0), 40.0, 7.0
B_DIR = (1 / math.sqrt(2), 1 / math.sqrt(2), 0.0)
C_CENTER, C_RADIUS, C_R = (0.0, -18.0, -25.0), 30.0, 6.0


def directions(n):
    """半球に均等に散らした単位ベクトル（フィボナッチ格子）。決定的。"""
    out = []
    golden = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = (i + 0.5) / n  # 0..1（上半球）
        r = math.sqrt(1 - z * z)
        out.append((r * math.cos(golden * i), r * math.sin(golden * i), z))
    return np.array(out)


def rot(orientation):
    if orientation == "axial":
        return np.eye(3)
    ax, az = math.radians(30), math.radians(20)
    rx = np.array([[1, 0, 0], [0, math.cos(ax), -math.sin(ax)], [0, math.sin(ax), math.cos(ax)]])
    rz = np.array([[math.cos(az), -math.sin(az), 0], [math.sin(az), math.cos(az), 0], [0, 0, 1]])
    return rz @ rx


def tensor(direction):
    e = np.asarray(direction, float)
    return L23 * np.eye(3) + (L1 - L23) * np.outer(e, e)


def build(world):
    """world: (..., 3) の LPS 座標。ラベル（0 外・1 本体・2 A・3 B・4 C）と主方向を返す。"""
    x, y, z = world[..., 0], world[..., 1], world[..., 2]
    label = np.zeros(x.shape, np.uint8)
    dirs = np.zeros(world.shape)
    label[(x / BODY_SEMI[0]) ** 2 + (y / BODY_SEMI[1]) ** 2 + (z / BODY_SEMI[2]) ** 2 <= 1] = 1
    a = (np.abs(x - A_CENTER[0]) <= A_HALF) & ((y - A_CENTER[1]) ** 2 + (z - A_CENTER[2]) ** 2 <= A_R ** 2)
    label[a] = 2
    dirs[a] = (1, 0, 0)
    rel = world - np.array(B_CENTER)
    along = rel @ np.array(B_DIR)
    perp = np.linalg.norm(rel - along[..., None] * np.array(B_DIR), axis=-1)
    b = (np.abs(along) <= B_HALF) & (perp <= B_R)
    label[b] = 3
    dirs[b] = B_DIR
    dx, dz = x - C_CENTER[0], z - C_CENTER[2]
    rho = np.hypot(dx, dz)
    c = (dz >= 0) & ((rho - C_RADIUS) ** 2 + (y - C_CENTER[1]) ** 2 <= C_R ** 2)
    label[c] = 4
    safe = np.where(rho > 0, rho, 1)
    tang = np.stack([-dz / safe, np.zeros_like(rho), dx / safe], axis=-1)
    dirs[c] = tang[c]
    return label, dirs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--orientation", choices=["axial", "oblique"], default="axial")
    ap.add_argument("--acq-per-volume", action="store_true", help="AcquisitionNumber をボリュームごとに変える（既定は全部 1）")
    ap.add_argument("--noise", type=float, default=0.0, help="Rician 雑音の σ（信号の単位）。既定 0")
    ap.add_argument("--flip-gx", action="store_true", help="負例用: タグに書く勾配方向の x の符号だけを反転する（信号と真値は変えない）")
    ap.add_argument("--patient-id", default=None)
    a = ap.parse_args()
    pid = a.patient_id or ("PH-DTI-AX" if a.orientation == "axial" else "PH-DTI-OB") + ("-FLIPX" if a.flip_gx else "")

    r = rot(a.orientation)
    row, col, nrm = r[:, 0], r[:, 1], r[:, 2]
    origin = -(row * (NX - 1) + col * (NY - 1) + nrm * (NZ - 1)) * PS / 2  # 格子の中心 = 患者座標の原点
    kk, jj, ii = np.mgrid[0:NZ, 0:NY, 0:NX]
    world = origin + ii[..., None] * row * PS + jj[..., None] * col * PS + kk[..., None] * nrm * PS
    label, dirs = build(world)

    g = directions(NDIR)
    bvals = [0.0] + [B] * NDIR
    bvecs = np.vstack([[0, 0, 0], g])
    dten = np.zeros(label.shape + (3, 3))
    dten[label == 1] = D_ISO * np.eye(3)
    fiber = label >= 2
    dten[fiber] = L23 * np.eye(3) + (L1 - L23) * np.einsum("ni,nj->nij", dirs[fiber], dirs[fiber])
    rng = np.random.default_rng(20261220)

    os.makedirs(os.path.join(a.out, "dwi"), exist_ok=True)
    study_uid, for_uid, series_uid = generate_uid(), generate_uid(), generate_uid()
    inst = 0
    for v, (bv, gv) in enumerate(zip(bvals, bvecs)):
        adc = np.einsum("i,...ij,j->...", gv, dten, gv)
        sig = np.where(label > 0, S0 * np.exp(-bv * adc), 0.0)
        if a.noise > 0:
            sig = np.hypot(sig + rng.normal(0, a.noise, sig.shape), rng.normal(0, a.noise, sig.shape))
        pix = np.clip(np.rint(sig), 0, 65535).astype("<u2")
        for z in range(NZ):
            inst += 1
            sop = generate_uid()
            meta = FileMetaDataset()
            meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
            meta.MediaStorageSOPInstanceUID = sop
            meta.TransferSyntaxUID = ExplicitVRLittleEndian
            meta.ImplementationClassUID = generate_uid()
            ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
            ds.SpecificCharacterSet = "ISO_IR 192"
            ds.SOPClassUID = meta.MediaStorageSOPClassUID
            ds.SOPInstanceUID = sop
            ds.PatientName = "PHANTOM^DTI"
            ds.PatientID = pid
            ds.StudyInstanceUID = study_uid
            ds.StudyDate = "20261220"
            ds.StudyDescription = f"Digital DTI phantom ({a.orientation})"
            ds.SeriesInstanceUID = series_uid
            ds.SeriesNumber = 1
            ds.SeriesDescription = f"Phantom DTI b{int(B)} {NDIR}dir"
            ds.Modality = "MR"
            ds.ImageType = ["ORIGINAL", "PRIMARY", "DIFFUSION", "NONE"]
            ds.FrameOfReferenceUID = for_uid
            ds.InstanceNumber = inst
            ds.AcquisitionNumber = v + 1 if a.acq_per_volume else 1
            ds.Rows, ds.Columns = NY, NX
            ds.PixelSpacing = [PS, PS]
            ds.SliceThickness = PS
            ds.SpacingBetweenSlices = PS
            ds.ImageOrientationPatient = [float(x) for x in (*row, *col)]
            ds.ImagePositionPatient = [float(x) for x in origin + z * nrm * PS]
            ds.SamplesPerPixel = 1
            ds.PhotometricInterpretation = "MONOCHROME2"
            ds.BitsAllocated = 16
            ds.BitsStored = 16
            ds.HighBit = 15
            ds.PixelRepresentation = 0
            ds.RescaleIntercept = 0
            ds.RescaleSlope = 1
            ds.WindowCenter = S0 / 2
            ds.WindowWidth = S0
            ds.add_new(0x00189087, "FD", float(bv))
            ds.add_new(0x00189075, "CS", "DIRECTIONAL" if bv > 0 else "NONE")
            if bv > 0:
                ds.add_new(0x00189089, "FD", [float(-gv[0] if a.flip_gx else gv[0]), float(gv[1]), float(gv[2])])
            ds.PixelData = pix[z].tobytes()
            ds.save_as(os.path.join(a.out, "dwi", f"v{v:02d}_z{z:02d}.dcm"), enforce_file_format=True)

    ev = np.array([L1, L23, L23])
    md = float(ev.mean())
    fa = float(math.sqrt(1.5 * ((ev - md) ** 2).sum() / (ev ** 2).sum()))
    idx = np.flatnonzero(fiber.ravel())
    truth = {
        "orientation": a.orientation, "flipGx": a.flip_gx, "dims": [NX, NY, NZ], "spacing": PS, "S0": S0, "noise": a.noise,
        "iop": [float(x) for x in (*row, *col)], "ipp0": [float(x) for x in origin], "sliceStep": [float(x) for x in nrm * PS],
        "bvals": bvals, "bvecsLps": bvecs.round(8).tolist(),
        "labelNames": {"0": "外", "1": "本体（等方）", "2": "束A x", "3": "束B 45°", "4": "束C 円弧"},
        "iso": {"md": D_ISO, "fa": 0.0, "ad": D_ISO, "rd": D_ISO},
        "fiber": {"md": md, "fa": fa, "ad": L1, "rd": L23},
        # 束の形（追跡の検査用）。長さは中心線に沿った値。円弧の束は、中心からの半径 rho の線の長さが pi * rho。
        "bundles": {
            "2": {"shape": "line", "centerLps": list(A_CENTER), "dirLps": [1.0, 0.0, 0.0], "lengthMm": 2 * A_HALF, "radiusMm": A_R},
            "3": {"shape": "line", "centerLps": list(B_CENTER), "dirLps": list(B_DIR), "lengthMm": 2 * B_HALF, "radiusMm": B_R},
            "4": {"shape": "arc", "centerLps": list(C_CENTER), "planeNormalLps": [0.0, 1.0, 0.0], "arcRadiusMm": C_RADIUS, "radiusMm": C_R,
                  "arcDegrees": 180.0, "lengthMm": math.pi * C_RADIUS},
        },
        "labels": label.ravel().tolist(),  # z-major: index = i + j*NX + k*NX*NY
        "fiberIndex": idx.tolist(),
        "fiberDirLps": dirs.reshape(-1, 3)[idx].round(6).tolist(),
    }
    json.dump(truth, open(os.path.join(a.out, "truth.json"), "w"))
    np.savetxt(os.path.join(a.out, "bvals.txt"), np.array(bvals)[None], fmt="%g")
    np.savetxt(os.path.join(a.out, "bvecs_lps.txt"), bvecs.T, fmt="%.8f")
    counts = {int(k): int((label == k).sum()) for k in range(5)}
    print("ok", a.out, "files", inst, "voxels per label", counts, "FA", round(fa, 6), "MD", md)


if __name__ == "__main__":
    main()
