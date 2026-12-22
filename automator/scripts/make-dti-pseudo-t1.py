"""
DTI の b = 0 から、正解つきの「擬似 T1」を作る（位置合わせの検査用。患者情報なし）。

    python make-dti-pseudo-t1.py <DTI の DICOM フォルダ> <出力フォルダ>

- DTI の b = 0（DiffusionBValue = 0 の全スライス）を、**既知の剛体変換 T** で別の格子（1 mm 等方・傾けた向き・新しい
  FrameOfReferenceUID）へ写し、濃淡を反転して T1 風にする（脳脊髄液が暗く、白質が明るい向き）。
- 同じ患者・同じ検査（PatientID・StudyInstanceUID を DTI と同じにする）。座標系だけ別。
- T は「DTI の患者座標（LPS, mm）→ 擬似 T1 の患者座標」の 4×4。`truth.json` に書く。位置合わせの結果（fixed = DTI → moving = T1）と同じ向き。
- 出力: <出力フォルダ>/dicom/*.dcm、truth.json、preview.png（3 断面。向きを目で見る用）。
"""
import glob
import json
import os
import sys

import numpy as np
import pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid
from scipy import ndimage

src, out = sys.argv[1], sys.argv[2]
os.makedirs(os.path.join(out, "dicom"), exist_ok=True)

# ── DTI の b = 0 を読む ──
slices = []
for f in sorted(glob.glob(os.path.join(src, "*"))):
    try:
        d = pydicom.dcmread(f)
    except Exception:
        continue
    if float(d.get("DiffusionBValue", -1)) == 0.0:
        slices.append(d)
assert len(slices) > 10, "b = 0 のスライスが見つからない"
iop = np.array(slices[0].ImageOrientationPatient, float)
rdir, cdir = iop[:3], iop[3:]
nrm = np.cross(rdir, cdir)
slices.sort(key=lambda d: float(np.dot(np.array(d.ImagePositionPatient, float), nrm)))
ipp0 = np.array(slices[0].ImagePositionPatient, float)
sy, sx = (float(v) for v in slices[0].PixelSpacing)  # PixelSpacing = [行間隔（行方向に進む＝列の向き）, 列間隔]
pos = np.array([float(np.dot(np.array(d.ImagePositionPatient, float) - ipp0, nrm)) for d in slices])
dz = float(np.mean(np.diff(pos)))
assert np.allclose(np.diff(pos), dz, atol=0.01), "スライスが等間隔でない"
vol = np.stack([d.pixel_array.astype(np.float32) * float(d.get("RescaleSlope", 1)) + float(d.get("RescaleIntercept", 0)) for d in slices])  # [k, j（行）, i（列）]
nk, nj, ni = vol.shape
print(f"DTI b=0: {ni}x{nj}x{nk}、{sx}x{sy}x{dz} mm、IOP の検算 |r|={np.linalg.norm(rdir):.6f} |c|={np.linalg.norm(cdir):.6f} r·c={np.dot(rdir, cdir):.2e}")

# ── 既知の剛体変換 T（DTI 世界 → 擬似 T1 世界）。DTI の体積の中心まわりの回転＋平行移動 ──
def rot(ax_deg):
    a, b, c = np.radians(ax_deg)
    Rx = np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])
    Ry = np.array([[np.cos(b), 0, np.sin(b)], [0, 1, 0], [-np.sin(b), 0, np.cos(b)]])
    Rz = np.array([[np.cos(c), -np.sin(c), 0], [np.sin(c), np.cos(c), 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


EULER = [5.0, -4.0, 8.0]
SHIFT = np.array([12.0, -9.0, 15.0])
R = rot(EULER)
center = ipp0 + (ni - 1) / 2 * sx * rdir + (nj - 1) / 2 * sy * cdir + (nk - 1) / 2 * dz * nrm
tvec = center - R @ center + SHIFT
T = np.eye(4)
T[:3, :3], T[:3, 3] = R, tvec

# ── 擬似 T1 の格子: 1 mm 等方、DTI とは別の傾き（LPS の軸を小さく傾ける）。範囲は T で写した DTI の箱を覆う ──
G = rot([-3.0, 2.0, 4.0])  # 列 = 擬似 T1 の x（行方向）・y（列方向）・z（法線）の向き
corners = np.array([ipp0 + a * (ni - 1) * sx * rdir + b * (nj - 1) * sy * cdir + c * (nk - 1) * dz * nrm for a in (0, 1) for b in (0, 1) for c in (0, 1)])
moved = corners @ R.T + tvec
loc = moved @ G  # 擬似 T1 の軸での座標
pad = 12.0
lo, hi = loc.min(0) - pad, loc.max(0) + pad
VOX = 1.0
dims = np.ceil((hi - lo) / VOX).astype(int)  # x, y, z
print(f"擬似 T1: {dims[0]}x{dims[1]}x{dims[2]}（{VOX} mm 等方）")
gx, gy = np.arange(dims[0]), np.arange(dims[1])
X, Y = np.meshgrid(gx, gy)  # [y, x]
Ti = np.linalg.inv(T)
mask_src = vol > 0.12 * np.percentile(vol[vol > 0], 99)
p99 = np.percentile(vol[mask_src], 99)
t1 = np.zeros((dims[2], dims[1], dims[0]), np.uint16)
for z in range(dims[2]):
    q = (lo[0] + X * VOX)[..., None] * G[:, 0] + (lo[1] + Y * VOX)[..., None] * G[:, 1] + (lo[2] + z * VOX) * G[:, 2]  # 擬似 T1 世界の点 [y, x, 3]
    p = q @ Ti[:3, :3].T + Ti[:3, 3]  # DTI 世界の点
    d = p - ipp0
    coords = np.stack([(d @ nrm) / dz, (d @ cdir) / sy, (d @ rdir) / sx])  # k, j, i
    v = ndimage.map_coordinates(vol, coords, order=1, mode="constant", cval=0.0)
    m = ndimage.map_coordinates(mask_src.astype(np.float32), coords, order=1, mode="constant", cval=0.0) > 0.5
    f = 100.0 + 800.0 * (1.0 - np.clip(v / p99, 0, 1))  # 反転: 信号が強い（脳脊髄液・b = 0 の高信号）ほど暗い
    t1[z] = np.where(m, f, 0).astype(np.uint16)

# ── DICOM に書く ──
ref = slices[0]
study_uid, series_uid, frame_uid = ref.StudyInstanceUID, generate_uid(), generate_uid()
iop_t1 = [float(v) for v in np.concatenate([G[:, 0], G[:, 1]])]
for z in range(dims[2]):
    ipp = lo[0] * G[:, 0] + lo[1] * G[:, 1] + (lo[2] + z * VOX) * G[:, 2]
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = MRImageStorage
    sop = generate_uid()
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SOPClassUID, ds.SOPInstanceUID = MRImageStorage, sop
    ds.PatientID, ds.PatientName = ref.get("PatientID", ""), ref.get("PatientName", "")
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study_uid, series_uid, frame_uid
    ds.StudyDate, ds.StudyTime = ref.get("StudyDate", ""), ref.get("StudyTime", "")
    ds.Modality, ds.SeriesNumber, ds.InstanceNumber = "MR", 9001, z + 1
    ds.SeriesDescription = "Pseudo T1 (synthetic, known rigid transform)"
    ds.ImageType = ["DERIVED", "SECONDARY"]
    ds.ImageOrientationPatient = iop_t1
    ds.ImagePositionPatient = [float(v) for v in ipp]
    ds.PixelSpacing, ds.SliceThickness, ds.SpacingBetweenSlices = [VOX, VOX], VOX, VOX
    ds.Rows, ds.Columns = int(dims[1]), int(dims[0])
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
    ds.RescaleSlope, ds.RescaleIntercept = 1, 0
    ds.WindowCenter, ds.WindowWidth = 500, 1000
    ds.PixelData = t1[z].tobytes()
    ds.save_as(os.path.join(out, "dicom", f"t1_{z:03d}.dcm"), write_like_original=False)

json.dump({
    "description": "DTI 世界（患者 LPS, mm）→ 擬似 T1 世界の剛体変換 T。位置合わせの fixed = DTI・moving = 擬似 T1 の結果の向きと同じ",
    "matrix": T.flatten().tolist(),
    "eulerDegAboutCenter": EULER, "shiftMm": SHIFT.tolist(), "centerLps": center.tolist(),
    "dti": {"dims": [ni, nj, nk], "voxelMm": [sx, sy, dz]},
    "pseudoT1": {"dims": dims.tolist(), "voxelMm": VOX, "iop": iop_t1},
}, open(os.path.join(out, "truth.json"), "w"), indent=1)

# ── 3 断面（向きを目で見る用。左: 擬似 T1、右: DTI の b = 0 を同じ向きで）──
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

fig, ax = plt.subplots(2, 3, figsize=(12, 8))
cz, cy, cx = dims[2] // 2, dims[1] // 2, dims[0] // 2
ax[0, 0].imshow(t1[cz], cmap="gray"); ax[0, 0].set_title("pseudo T1 axial")
ax[0, 1].imshow(t1[:, cy, :], cmap="gray", origin="lower"); ax[0, 1].set_title("pseudo T1 coronal")
ax[0, 2].imshow(t1[:, :, cx], cmap="gray", origin="lower"); ax[0, 2].set_title("pseudo T1 sagittal")
ax[1, 0].imshow(vol[nk // 2], cmap="gray"); ax[1, 0].set_title("DTI b0 axial")
ax[1, 1].imshow(vol[:, nj // 2, :], cmap="gray", origin="lower"); ax[1, 1].set_title("DTI b0 coronal")
ax[1, 2].imshow(vol[:, :, ni // 2], cmap="gray", origin="lower"); ax[1, 2].set_title("DTI b0 sagittal")
fig.savefig(os.path.join(out, "preview.png"), dpi=70)
print("書き出しました:", out)
