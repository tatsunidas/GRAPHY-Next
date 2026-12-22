"""
IXI（CC BY-SA 3.0、https://brain-development.org/ixi-dataset/）の 1 被験者の DTI と T1 を、検査用の DICOM にする（患者情報なし）。

    python ixi-to-dicom.py check <DTI の nii.gz があるフォルダ> <被験者 ID 例 IXI002-Guys-0828> <bvecs.txt>
    python ixi-to-dicom.py write <同上> <ID> <bvecs.txt> <T1 の nii.gz> <出力フォルダ> <候補名>

- DTI: 体積 00 が b = 0、01〜16 が bvecs.txt の 16 列（b = 1000）に対応する（体積 00 の信号が他の約 2.3 倍で b = 0 と確かめた。
  配布の bvals.txt は 16 個で、体積数 17 と合わない。先頭の 0 は誤りで、16 方向はすべて b = 1000 と扱う）。
- 勾配方向の座標系・軸の入れ替え・符号は配布物に書かれていない。`check` が候補（座標系 2 × 軸の入れ替え 6 × 符号 8）ごとにテンソルを当てはめ、
  全脳の追跡の平均の長さ（dwigradcheck と同じ考え方）を比べる。**IXI002 では決め手にならなかった**（1 位 11.4 mm・2 位 11.2 mm・中央値 9.7 mm 前後、
  脳梁の左右・放線冠の広がりによる符号の検査も一貫しなかった）。したがって `write` の候補名は利用者が指定し、線の向き・色は未確認として扱う
  （位置合わせの検査には b = 0 しか使わないので、勾配の向きは結果に影響しない）。
- 向きは補間せず、NIfTI の affine から LPS の IOP・IPP を直接作る（IOP は単位ベクトルで直交、IPP はスライスが法線方向に等間隔）。
- DTI と T1 は同じ患者・同じ検査、座標系（FrameOfReferenceUID）だけ別（NIfTI には座標系の UID が無い）。
"""
import glob
import itertools
import json
import os
import sys

import nibabel as nib
import numpy as np


def load_dti(folder, sid):
    files = sorted(glob.glob(os.path.join(folder, f"{sid}-DTI-*.nii.gz")))
    assert len(files) == 17, f"体積が 17 個でない: {len(files)}"
    imgs = [nib.load(f) for f in files]
    A = imgs[0].affine
    for i in imgs:
        assert np.allclose(i.affine, A) and i.shape == imgs[0].shape
    vol = np.stack([np.asarray(i.dataobj, np.float32) for i in imgs])  # [m, x, y, z]
    return vol, A


def read_bvecs(path):
    b = np.loadtxt(path)
    assert b.shape == (3, 16), b.shape
    return b.T  # [16, 3]


def unit_columns(A):
    M = A[:3, :3]
    return M / np.linalg.norm(M, axis=0)


def candidate_dirs(bvec, A):
    """候補ごとの、16 方向の患者座標（LPS）の単位ベクトル [16, 3]。名前 → 配列。"""
    out = {}
    Anorm = unit_columns(A)
    lps = np.diag([-1.0, -1.0, 1.0])
    for frame in ("voxel", "ras"):
      for perm in itertools.permutations(range(3)):
        for signs in itertools.product((1, -1), repeat=3):
            s = np.array(signs, float)
            b = bvec[:, perm] * s
            ras = b @ Anorm.T if frame == "voxel" else b  # voxel: 画素軸の成分 → 世界（RAS）
            g = ras @ lps.T
            g = g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
            name = f"{frame}:p{''.join(map(str, perm))}:{'x' if s[0] < 0 else '+'}{'y' if s[1] < 0 else '+'}{'z' if s[2] < 0 else '+'}"  # x・y・z は反転した軸
            out[name] = g
    return out


def fit_tensor_pdd(vol, A, g, b=1000.0):
    """対数線形の最小二乗でテンソルを当てはめ、FA と主方向（画素軸 [x, y, z] ベースのベクトル。患者座標の LPS）を返す。"""
    S0 = np.maximum(vol[0], 1.0)
    S = np.maximum(vol[1:], 1.0)
    y = -np.log(S / S0) / b  # [16, x, y, z] = g^T D g
    X = np.stack([g[:, 0] ** 2, g[:, 1] ** 2, g[:, 2] ** 2, 2 * g[:, 0] * g[:, 1], 2 * g[:, 0] * g[:, 2], 2 * g[:, 1] * g[:, 2]], 1)  # [16, 6]
    P = np.linalg.pinv(X)  # [6, 16]
    mask = (vol[0] > 0.2 * np.percentile(vol[0][vol[0] > 0], 99)) & (S[:].min(0) > 1.0)
    idx = np.where(mask)
    Y = y[:, mask]  # [16, n]
    d = P @ Y  # [6, n]
    D = np.zeros((d.shape[1], 3, 3))
    D[:, 0, 0], D[:, 1, 1], D[:, 2, 2] = d[0], d[1], d[2]
    D[:, 0, 1] = D[:, 1, 0] = d[3]
    D[:, 0, 2] = D[:, 2, 0] = d[4]
    D[:, 1, 2] = D[:, 2, 1] = d[5]
    w, V = np.linalg.eigh(D)
    w = np.clip(w, 0, None)
    md = w.mean(1)
    fa = np.sqrt(1.5 * ((w - md[:, None]) ** 2).sum(1) / np.maximum((w ** 2).sum(1), 1e-12))
    pdd = V[:, :, 2]  # 最大固有値の固有ベクトル（LPS）
    FA = np.zeros(vol.shape[1:], np.float32)
    PDD = np.zeros(vol.shape[1:] + (3,), np.float32)
    FA[idx] = fa
    PDD[idx] = pdd
    return FA, PDD


def mean_track_length(FA, PDD, A, n_seeds=4000, step=0.5, fa_min=0.25, max_angle=45.0, max_len=200.0, seed=1):
    """単純なオイラー法（最近傍の主方向、向きは直前に合わせる）で全脳の追跡をして、両方向を足した長さの平均 [mm] を返す。"""
    rng = np.random.default_rng(seed)
    lps = np.diag([-1.0, -1.0, 1.0])
    Aras = A.copy()
    Ainv = np.linalg.inv(A)

    def to_vox(p_lps):  # LPS の点 → 画素 index（浮動小数）
        ras = p_lps @ lps.T
        return ras @ Ainv[:3, :3].T + Ainv[:3, 3]

    cand = np.argwhere(FA > 0.4)
    pick = cand[rng.choice(len(cand), size=min(n_seeds, len(cand)), replace=False)]
    ras0 = (pick @ Aras[:3, :3].T + Aras[:3, 3])
    p0 = ras0 @ lps.T
    cos_max = np.cos(np.radians(max_angle))
    total = np.zeros(len(p0))
    for sign in (1.0, -1.0):
        p = p0.copy()
        v = np.zeros_like(p)
        first = True
        alive = np.ones(len(p), bool)
        for _ in range(int(max_len / step)):
            ij = np.rint(to_vox(p)).astype(int)
            inside = (ij >= 0).all(1) & (ij < np.array(FA.shape)).all(1)
            alive &= inside
            ij = np.clip(ij, 0, np.array(FA.shape) - 1)
            fa = FA[ij[:, 0], ij[:, 1], ij[:, 2]]
            d = PDD[ij[:, 0], ij[:, 1], ij[:, 2]]
            if first:
                v = d * sign
                first = False
            else:
                flip = (d * v).sum(1) < 0
                d = np.where(flip[:, None], -d, d)
                alive &= ((d * v).sum(1) >= cos_max)
                v = d
            alive &= fa >= fa_min
            if not alive.any():
                break
            p = np.where(alive[:, None], p + v * step, p)
            total += alive * step
    return float(total.mean())


def check(folder, sid, bvecs):
    vol, A = load_dti(folder, sid)
    cands = candidate_dirs(read_bvecs(bvecs), A)
    rows = []
    for name, g in cands.items():
        FA, PDD = fit_tensor_pdd(vol, A, g)
        rows.append((mean_track_length(FA, PDD, A), name))
        print(f"{name:16s} 平均の長さ {rows[-1][0]:7.2f} mm", flush=True)
    rows.sort(reverse=True)
    print("\n順位:")
    for r, n in rows[:6]:
        print(f"  {n:16s} {r:7.2f}")
    print(f"1 位 / 2 位 = {rows[0][0] / rows[1][0]:.3f}、1 位 / 中央値 = {rows[0][0] / np.median([r for r, _ in rows]):.3f}")
    return rows


def write(folder, sid, bvecs, t1_path, out, cand_name):
    import pydicom
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid

    vol, A = load_dti(folder, sid)
    g = candidate_dirs(read_bvecs(bvecs), A)[cand_name]
    study, dti_series, dti_for, t1_series, t1_for = (generate_uid() for _ in range(5))
    lps = np.diag([-1.0, -1.0, 1.0])

    def geom(aff):
        M = lps @ aff[:3, :3]
        sx, sy, sz = np.linalg.norm(M, axis=0)
        r, c, n = M[:, 0] / sx, M[:, 1] / sy, M[:, 2] / sz
        assert abs(np.dot(r, c)) < 1e-3 and abs(np.dot(r, n)) < 1e-3 and abs(np.dot(c, n)) < 1e-3, "軸が直交しない（せん断）"
        origin = lps @ aff[:3, 3]
        return r, c, n, sx, sy, sz, origin

    def base(series, frame_uid, number, desc, rows, cols, zi):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = MRImageStorage
        sop = generate_uid()
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SpecificCharacterSet = "ISO_IR 192"
        ds.SOPClassUID, ds.SOPInstanceUID = MRImageStorage, sop
        ds.PatientID, ds.PatientName = "IXI-" + sid.split("-")[0], "IXI^" + sid.split("-")[0]
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame_uid
        ds.StudyDate = "20000101"
        ds.StudyDescription = "IXI (CC BY-SA 3.0) converted for registration check"
        ds.Modality, ds.SeriesNumber, ds.InstanceNumber, ds.SeriesDescription = "MR", number, zi, desc
        ds.ImageType = ["DERIVED", "SECONDARY"]
        ds.Rows, ds.Columns, ds.SamplesPerPixel, ds.PhotometricInterpretation = rows, cols, 1, "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        return ds

    # ── DTI: 体積ごとに、スライス k の DICOM（b 値・勾配方向は標準タグで）──
    r, c, n, sx, sy, sz, org = geom(A)
    nx, ny, nz = vol.shape[1:]
    d1 = os.path.join(out, "dti")
    os.makedirs(d1, exist_ok=True)
    for m in range(17):
        for k in range(nz):
            ds = base(dti_series, dti_for, 1, "IXI DTI b1000 16dir", ny, nx, m * nz + k + 1)
            ds.ImageOrientationPatient = [float(v) for v in np.concatenate([r, c])]
            ds.ImagePositionPatient = [float(v) for v in org + k * sz * n]
            ds.PixelSpacing, ds.SliceThickness, ds.SpacingBetweenSlices = [float(sy), float(sx)], float(sz), float(sz)
            ds.RepetitionTime, ds.EchoTime = 5000, 100
            ds.DiffusionBValue = 0.0 if m == 0 else 1000.0
            ds.DiffusionGradientOrientation = [0.0, 0.0, 0.0] if m == 0 else [float(v) for v in g[m - 1]]
            sl = vol[m, :, :, k].T  # [y, x]
            ds.RescaleSlope, ds.RescaleIntercept = 1, 0
            ds.PixelData = np.clip(np.rint(sl), 0, 65535).astype(np.uint16).tobytes()
            ds.save_as(os.path.join(d1, f"dti_{m:02d}_{k:03d}.dcm"), write_like_original=False)

    # ── T1 ──
    img = nib.load(t1_path)
    tv = np.asarray(img.dataobj, np.float32)
    r, c, n, sx, sy, sz, org = geom(img.affine)
    nx, ny, nz = tv.shape
    d2 = os.path.join(out, "t1")
    os.makedirs(d2, exist_ok=True)
    top = float(np.percentile(tv[tv > 0], 99.5))
    for k in range(nz):
        ds = base(t1_series, t1_for, 2, "IXI T1", ny, nx, k + 1)
        ds.ImageOrientationPatient = [float(v) for v in np.concatenate([r, c])]
        ds.ImagePositionPatient = [float(v) for v in org + k * sz * n]
        ds.PixelSpacing, ds.SliceThickness, ds.SpacingBetweenSlices = [float(sy), float(sx)], float(sz), float(sz)
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        ds.PixelData = np.clip(np.rint(tv[:, :, k].T), 0, 65535).astype(np.uint16).tobytes()
        ds.WindowCenter, ds.WindowWidth = top / 2, top
        ds.save_as(os.path.join(d2, f"t1_{k:03d}.dcm"), write_like_original=False)
    json.dump({"candidate": cand_name, "subject": sid, "license": "CC BY-SA 3.0 (IXI dataset, https://brain-development.org/ixi-dataset/)"}, open(os.path.join(out, "info.json"), "w"), indent=1)
    print("書き出しました:", out)


if __name__ == "__main__":
    if sys.argv[1] == "check":
        check(*sys.argv[2:5])
    else:
        write(*sys.argv[2:8])
