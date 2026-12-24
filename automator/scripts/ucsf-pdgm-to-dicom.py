"""
UCSF-PDGM（TCIA、CC BY 4.0。DOI 10.7937/tcia.bdgf-8v37）の 1 症例の DTI・T1・腫瘍セグメンテーションを、検査用の DICOM にする。
引用: Calabrese E, et al. The University of California San Francisco Preoperative Diffuse Glioma MRI (UCSF-PDGM) Dataset.
Radiol Artif Intell 2022（TCIA Version 5）。配布は NIfTI のみ（元の DICOM は提供されない）。患者名・ID は症例番号だけの匿名にする。

    python ucsf-pdgm-to-dicom.py check <症例フォルダ> <症例 ID 例 UCSF-PDGM-0010> <bval> <出力フォルダ>
    python ucsf-pdgm-to-dicom.py write <症例フォルダ> <症例 ID> <bval> <出力フォルダ> <候補名>

症例フォルダに必要なもの: <ID>_DTI_eddy_noreg.nii.gz・<ID>_DTI_eddy.eddy_rotated_bvecs・<ID>_T1.nii.gz・<ID>_tumor_segmentation.nii.gz。
依存: numpy・nibabel・pydicom・highdicom・matplotlib（`check` は FSL の dtifit も使う。FSLDIR を設定しておく）。

- `check`: FSL dtifit（bval・eddy 補正後に回転した bvecs）の主方向（V1）を基準に、勾配方向の候補（軸の入れ替えは脳梁・脳幹の向きで先に除外し、符号 8 通り）
  ごとに自前の対数線形のテンソル当てはめを行い、主方向の向きの一致（|cos| の中央値）で選ぶ。**FA は回転に対して不変で候補を区別できない**（全候補が相関 0.999）。
  テンソルは g と −g で変わらないので、全体の符号は結果に影響しない（軸ごとの符号・入れ替えは影響する）。UCSF-PDGM-0010 では、bvec を画素軸のまま使う
  `voxel:p012:+++` が 1.000、ほかの符号の組は 0.63〜0.73 だった（この画像は affine の行列式が負で、FSL の規約どおり）。
- `write`: DTI（体積ごと・スライスごとの MR DICOM。b 値・勾配方向は標準タグ）、T1（別の座標系 UID ＝ 位置合わせの試験になる）、
  腫瘍の DICOM SEG（ラベル 1・2・4 を別のセグメントに）。向きは補間せず、NIfTI の affine から LPS の IOP・IPP を直接作る。
- 腫瘍ラベル値の意味は配布元に明記が無い（BraTS 2021 の慣例: 1 = 壊死・非造影腫瘍、2 = 浮腫、4 = 造影腫瘍）。セグメント名に「慣例」と付ける。
- b 値は配布の bval（b = 0 が 1、方向つきが 55 で b = 2000）。DTI は T1 に位置合わせされていない元の向き・間隔（noreg）。
"""
import glob
import importlib.util
import json
import os
import subprocess
import sys

import nibabel as nib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("ixi_to_dicom", os.path.join(HERE, "ixi-to-dicom.py"))
ixi = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ixi)  # candidate_dirs・fit_tensor_pdd・mean_track_length を使う（IXI と同じ検査の道具）

LABELS = [(1, "Label 1 (BraTS convention: necrotic / non-enhancing tumor)"), (2, "Label 2 (BraTS convention: edema)"), (4, "Label 4 (BraTS convention: enhancing tumor)")]


def load_case(folder, cid, bval_path):
    img = nib.load(os.path.join(folder, f"{cid}_DTI_eddy_noreg.nii.gz"))
    data = np.asarray(img.dataobj, np.float32)  # [x, y, z, m]
    vol = np.moveaxis(data, 3, 0)  # [m, x, y, z]
    bvec = np.loadtxt(os.path.join(folder, f"{cid}_DTI_eddy.eddy_rotated_bvecs"))  # [3, m]
    bval = np.loadtxt(bval_path)
    assert vol.shape[0] == bvec.shape[1] == bval.shape[0], (vol.shape, bvec.shape, bval.shape)
    assert bval[0] == 0 and np.allclose(bval[1:], bval[1], atol=1), "b 値が想定（b=0 が先頭、残りが同じ値）と違う"
    assert np.linalg.norm(bvec[:, 0]) < 1e-6 and np.allclose(np.linalg.norm(bvec[:, 1:], axis=0), 1, atol=1e-2)
    return vol, img.affine, bvec[:, 1:].T.copy(), float(bval[1])  # bvec [55, 3]


def crop_to_brain(vol, A):
    m = vol[0] > 0
    lo = np.array([np.where(m.any(axis=tuple(j for j in range(3) if j != a)))[0][[0, -1]] for a in range(3)])[:, 0]
    hi = np.array([np.where(m.any(axis=tuple(j for j in range(3) if j != a)))[0][[0, -1]] for a in range(3)])[:, 1]
    sl = tuple(slice(int(l), int(h) + 1) for l, h in zip(lo, hi))
    T = np.eye(4)
    T[:3, 3] = lo
    return vol[(slice(None),) + sl], A @ T, m[sl]


def check(folder, cid, bval_path, out):
    os.makedirs(out, exist_ok=True)
    vol, A, bvec, b = load_case(folder, cid, bval_path)
    print(f"DTI {vol.shape[1:]}、方向 {bvec.shape[0]}、b = {b:.0f}、affine の軸（LPS 化前）:\n{np.round(A, 3)}")
    # FSL dtifit（基準）。マスクは b = 0 が正の画素（頭蓋骨除去済み）。
    nii = os.path.join(folder, f"{cid}_DTI_eddy_noreg.nii.gz")
    mask = os.path.join(out, "mask.nii.gz")
    nib.save(nib.Nifti1Image((vol[0] > 0).astype(np.uint8), A), mask)
    env = dict(os.environ, FSLOUTPUTTYPE="NIFTI_GZ")
    fsl = os.path.join(os.environ.get("FSLDIR", os.path.expanduser("~/fsl")), "share", "fsl", "bin", "dtifit")
    subprocess.run([fsl, "-k", nii, "-o", os.path.join(out, "dt"), "-m", mask, "-r", os.path.join(folder, f"{cid}_DTI_eddy.eddy_rotated_bvecs"), "-b", bval_path], check=True, env=env, stdout=subprocess.DEVNULL)
    fsl_fa = np.asarray(nib.load(os.path.join(out, "dt_FA.nii.gz")).dataobj, np.float32)
    # 自前の当てはめ（脳の箱に切り出す）
    cv, cA, cmask = crop_to_brain(vol, A)
    cfa = fsl_fa[tuple(slice(int(l), int(l) + s) for l, s in zip(np.round(np.linalg.inv(A)[:3, :3] @ cA[:3, 3] + np.linalg.inv(A)[:3, 3]).astype(int), cv.shape[1:]))]
    v1 = np.asarray(nib.load(os.path.join(out, "dt_V1.nii.gz")).dataobj, np.float32)  # FSL: 画素軸基準の主方向
    lo = np.round(np.linalg.inv(A)[:3, :3] @ cA[:3, 3] + np.linalg.inv(A)[:3, 3]).astype(int)
    v1c = v1[tuple(slice(int(l), int(l) + s) for l, s in zip(lo, cv.shape[1:]))]
    An = A[:3, :3] / np.linalg.norm(A[:3, :3], axis=0)
    lpsm = np.diag([-1.0, -1.0, 1.0])
    cands = ixi.candidate_dirs(bvec, A)
    rows = []
    # FA は回転に対して不変で候補を区別できない（全候補が同じ相関になる）。区別は主方向（V1）の向きの一致で行う（符号は問わない |cos|）。
    for name, g in cands.items():
        if not name.startswith("voxel:p012"):  # 軸の入れ替えは脳梁・脳幹の向きで先に除外済み（記録: 脳梁 |PDD_x| 0.65 対 0.39、脳幹 |PDD_z| 0.66 対 0.35〜0.44）
            continue
        FA, PDD = ixi.fit_tensor_pdd(cv, cA, g, b=b)
        ok = (FA > 0.45) & cmask & (FA > 0)
        w = (v1c[ok] @ An.T) @ lpsm.T
        dot = np.abs((PDD[ok] * w).sum(1))
        rows.append((float(np.median(dot)), name))
        print(f"{name:16s} 対 dtifit の V1 の |cos| 中央値 {rows[-1][0]:.3f}（{int(ok.sum())} 画素）", flush=True)
    rows.sort(reverse=True)
    print(f"\n採用: {rows[0][1]}（{rows[0][0]:.3f}）、次点 {rows[1][1]}（{rows[1][0]:.3f}）。同じ g を符号だけ入れ替えた名前は同じ結果（テンソルは g と −g で不変）。")
    json.dump({"ranking": [[n, c] for c, n in rows], "b": b}, open(os.path.join(out, "check.json"), "w"), indent=1)
    return rows


def write(folder, cid, bval_path, out, cand_name):
    import pydicom
    from highdicom.seg import Segmentation, SegmentationTypeValues, SegmentDescription
    from highdicom.seg.enum import SegmentAlgorithmTypeValues
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.sr.codedict import codes
    from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid

    vol, A, bvec, b = load_case(folder, cid, bval_path)
    g = ixi.candidate_dirs(bvec, A)[cand_name]
    study, dti_series, dti_for, t1_series, t1_for = (generate_uid() for _ in range(5))
    lps = np.diag([-1.0, -1.0, 1.0])

    def geom(aff):
        M = lps @ aff[:3, :3]
        sx, sy, sz = np.linalg.norm(M, axis=0)
        r, c, n = M[:, 0] / sx, M[:, 1] / sy, M[:, 2] / sz
        assert abs(np.dot(r, c)) < 1e-3 and abs(np.dot(r, n)) < 1e-3 and abs(np.dot(c, n)) < 1e-3, "軸が直交しない（せん断）"
        return r, c, n, sx, sy, sz, lps @ aff[:3, 3]

    def base(series, frame_uid, number, desc, rows, cols, inst):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = MRImageStorage
        sop = generate_uid()
        meta.MediaStorageSOPInstanceUID = sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SpecificCharacterSet = "ISO_IR 192"
        ds.SOPClassUID, ds.SOPInstanceUID = MRImageStorage, sop
        ds.PatientID, ds.PatientName = cid, cid.replace("-", "^")
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame_uid
        ds.StudyDate = "20000101"
        ds.StudyDescription = "UCSF-PDGM (CC BY 4.0) converted for tractography check"
        ds.Modality, ds.SeriesNumber, ds.InstanceNumber, ds.SeriesDescription = "MR", number_of(series), inst, desc
        ds.ImageType = ["DERIVED", "SECONDARY"]
        ds.Rows, ds.Columns, ds.SamplesPerPixel, ds.PhotometricInterpretation = rows, cols, 1, "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        return ds

    numbers = {dti_series: 1, t1_series: 2}
    number_of = lambda s: numbers[s]  # noqa: E731

    def geometry(ds, r, c, n, sx, sy, sz, org, k):
        ds.ImageOrientationPatient = [float(v) for v in np.concatenate([r, c])]
        ds.ImagePositionPatient = [float(v) for v in org + k * sz * n]
        ds.PixelSpacing, ds.SliceThickness, ds.SpacingBetweenSlices = [float(sy), float(sx)], float(sz), float(sz)

    # ── DTI ──
    r, c, n, sx, sy, sz, org = geom(A)
    m_n, nx, ny, nz = vol.shape
    d1 = os.path.join(out, "dti")
    os.makedirs(d1, exist_ok=True)
    top = float(np.percentile(vol[0][vol[0] > 0], 99.5))
    for m in range(m_n):
        for k in range(nz):
            ds = base(dti_series, dti_for, 1, f"UCSF DTI b{b:.0f} {m_n - 1}dir", ny, nx, m * nz + k + 1)
            geometry(ds, r, c, n, sx, sy, sz, org, k)
            ds.RepetitionTime, ds.EchoTime = 5000, 100
            ds.DiffusionBValue = 0.0 if m == 0 else b
            ds.DiffusionGradientOrientation = [0.0, 0.0, 0.0] if m == 0 else [float(v) for v in g[m - 1]]
            ds.RescaleSlope, ds.RescaleIntercept = 1, 0
            ds.PixelData = np.clip(np.rint(vol[m, :, :, k].T), 0, 65535).astype(np.uint16).tobytes()
            ds.save_as(os.path.join(d1, f"dti_{m:02d}_{k:03d}.dcm"), write_like_original=False)

    # ── T1 ──
    t1img = nib.load(os.path.join(folder, f"{cid}_T1.nii.gz"))
    tv = np.asarray(t1img.dataobj, np.float32)
    r, c, n, sx, sy, sz, org = geom(t1img.affine)
    tx, ty, tz = tv.shape
    d2 = os.path.join(out, "t1")
    os.makedirs(d2, exist_ok=True)
    topt = float(np.percentile(tv[tv > 0], 99.5))
    for k in range(tz):
        ds = base(t1_series, t1_for, 2, "UCSF T1 (skull-stripped, T2/FLAIR space)", ty, tx, k + 1)
        geometry(ds, r, c, n, sx, sy, sz, org, k)
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        ds.PixelData = np.clip(np.rint(tv[:, :, k].T), 0, 65535).astype(np.uint16).tobytes()
        ds.WindowCenter, ds.WindowWidth = topt / 2, topt
        ds.save_as(os.path.join(d2, f"t1_{k:03d}.dcm"), write_like_original=False)

    # ── 腫瘍 SEG（T1 の格子。DICOM を読み戻し、IPP から NIfTI の添字を求めて並べる）──
    seg_img = nib.load(os.path.join(folder, f"{cid}_tumor_segmentation.nii.gz"))
    assert seg_img.shape == t1img.shape and np.allclose(seg_img.affine, t1img.affine), "腫瘍のマスクと T1 の格子が違う"
    sv = np.asarray(seg_img.dataobj)
    assert set(np.unique(sv).tolist()) <= {0, 1, 2, 4}, np.unique(sv)
    ds_list = [pydicom.dcmread(f) for f in sorted(glob.glob(os.path.join(d2, "*.dcm")))]
    iop = np.array(ds_list[0].ImageOrientationPatient, float)
    nrm = np.cross(iop[:3], iop[3:])
    ds_list.sort(key=lambda d: float(np.dot(np.array(d.ImagePositionPatient, float), nrm)))
    inv = np.linalg.inv(t1img.affine)
    lab = np.zeros((len(ds_list), ty, tx), np.uint8)
    remap = {1: 1, 2: 2, 4: 3}
    for i, d in enumerate(ds_list):
        ras = lps @ np.array(d.ImagePositionPatient, float)
        k = inv[:3, :3] @ ras + inv[:3, 3]
        assert abs(k[0]) < 1e-3 and abs(k[1]) < 1e-3 and abs(k[2] - round(k[2])) < 1e-3, k
        sl = sv[:, :, int(round(k[2]))].T
        for v, s in remap.items():
            lab[i][sl == v] = s
    descs = [
        SegmentDescription(segment_number=s, segment_label=name, segmented_property_category=codes.SCT.MorphologicallyAbnormalStructure,
                           segmented_property_type=codes.SCT.Neoplasm, algorithm_type=SegmentAlgorithmTypeValues.MANUAL)
        for (v, name), s in zip(LABELS, (1, 2, 3))
    ]
    seg = Segmentation(source_images=ds_list, pixel_array=lab, segmentation_type=SegmentationTypeValues.BINARY, segment_descriptions=descs,
                       series_instance_uid=generate_uid(), series_number=9100, sop_instance_uid=generate_uid(), instance_number=1,
                       manufacturer="synthetic", manufacturer_model_name="ucsf-pdgm-to-dicom", software_versions="1", device_serial_number="0",
                       series_description="SEG tumor labels 1/2/4 (UCSF-PDGM, BraTS convention)")
    d3 = os.path.join(out, "seg")
    os.makedirs(d3, exist_ok=True)
    seg.save_as(os.path.join(d3, "seg.dcm"))
    counts = {str(v): int((sv == v).sum()) for v, _ in LABELS}
    vox = float(np.prod(np.linalg.norm(t1img.affine[:3, :3], axis=0)))
    json.dump({"candidate": cand_name, "case": cid, "b": b, "voxelsByLabel": counts, "t1VoxelMm3": vox,
               "volumeMlByLabel": {k: v * vox / 1000 for k, v in counts.items()},
               "license": "CC BY 4.0, TCIA UCSF-PDGM v5, DOI 10.7937/tcia.bdgf-8v37 (Calabrese et al. 2022)"}, open(os.path.join(out, "info.json"), "w"), indent=1)
    print("書き出しました:", out, counts)


if __name__ == "__main__":
    if sys.argv[1] == "check":
        check(*sys.argv[2:6])
    else:
        write(*sys.argv[2:7])
