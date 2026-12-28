#!/usr/bin/env python3
"""DTI プラグインの FA・MD・主方向を、FSL dtifit の出力と突き合わせる（公開の脳 DTI 用）。

サブコマンド:
  fsl      DICOM → dcm2niix → bet → dtifit（OLS・WLS と、負例用に bvec を壊した 2 通り）。前回の作業物は先に消す。
  fsl-nifti  元の NIfTI・bval・bvec に直接 dtifit（DICOM 化を通らない。頭蓋骨除去済みで bet 不要、脳マスクは b0 > 0）。出力の層構造は fsl と同じ。
  prep     アプリが保存した FA の派生シリーズを読み、画素の対応（DICOM の LPS ↔ NIfTI）を検査し、
           主方向を読む標本（FA の層ごとに無作為。層は FSL の WLS の FA で決める）を JSON で出す。
  compare  保存した FA・MD の全画素と、読んだ標本の主方向を、dtifit（OLS・WLS）・負例と突き合わせる。指標を JSON と画像で出す。

「同等」の基準（最大化せずに決める）: dtifit の 2 つの標準の推定法（OLS と WLS）の差を許容幅とし、
プラグイン対 WLS の差（95 パーセンタイル）がそれ以下に収まるか（比 ≤ 1）で判定する。
負例（bvec の x の符号反転・x と y の入れ替え）は、同じ判定で「落ちる」ことを確かめる。

使い方は dtiFslCompareCheck.ts を参照。numpy・pydicom は system の python3、nibabel は DTI_VENV_SITE（tractfile-venv の site-packages）から読む。
"""
import argparse
import glob
import json
import os
import shutil
import subprocess
import sys

VENV = os.environ.get("DTI_VENV_SITE") or (glob.glob(os.path.expanduser("~/dti-data/tractfile-venv/lib/python*/site-packages")) or [""])[0]
if VENV:
    sys.path.append(VENV)  # 末尾に足す: numpy は system のものを使い、nibabel だけ venv から読む
import numpy as np  # noqa: E402

FSL = os.environ.get("FSLDIR", os.path.expanduser("~/fsl"))
ENV = {**os.environ, "FSLDIR": FSL, "FSLOUTPUTTYPE": "NIFTI", "PATH": f"{FSL}/bin:" + os.environ["PATH"]}
STRATA = [("FA<0.2", 0.0, 0.2), ("0.2<=FA<0.5", 0.2, 0.5), ("FA>=0.5", 0.5, 9.0)]
METHODS = ["ols", "wls", "flipx", "swapxy"]


def run(cmd, **kw):
    r = subprocess.run(cmd, env=ENV, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        raise SystemExit(f"失敗: {' '.join(cmd)}\n{r.stdout}\n{r.stderr}")
    return r.stdout


# ---------------------------------------------------------------- fsl
def cmd_fsl(a):
    for sub in ("nii", "ols", "wls", "ols_flipx", "ols_swapxy"):
        shutil.rmtree(os.path.join(a.work, sub), ignore_errors=True)
    for f in glob.glob(os.path.join(a.work, "b0*")):
        os.remove(f)
    os.makedirs(os.path.join(a.work, "nii"), exist_ok=True)
    out = run(["dcm2niix", "-z", "n", "-b", "y", "-f", "dti", "-o", os.path.join(a.work, "nii"), a.dicom])
    print(out.strip().splitlines()[-1])
    nii, bval, bvec = (os.path.join(a.work, "nii", f"dti{e}") for e in (".nii", ".bval", ".bvec"))
    if a.ref:  # 公開の参照（取り違え・版違いの検出）
        import nibabel as nib

        same = np.array_equal(np.asarray(nib.load(nii).dataobj), np.asarray(nib.load(a.ref + ".nii").dataobj))
        same &= np.allclose(np.loadtxt(bvec), np.loadtxt(a.ref + ".bvec"), atol=1e-6) and np.array_equal(np.loadtxt(bval), np.loadtxt(a.ref + ".bval"))
        print("参照（Ref）の NIfTI・bval・bvec と一致:", bool(same))
        if not same:
            raise SystemExit("参照と一致しません")
    b0 = os.path.join(a.work, "b0")
    run(["fslroi", nii, b0, "0", "1"])
    run(["bet", b0, b0 + "_brain", "-m", "-f", "0.3", "-R"])
    mask = b0 + "_brain_mask"
    v = np.loadtxt(bvec)
    variants = {"ols": (v, []), "wls": (v, ["--wls"]), "ols_flipx": (v * np.array([[-1], [1], [1]]), []), "ols_swapxy": (v[[1, 0, 2]], [])}
    for name, (vec, extra) in variants.items():
        d = os.path.join(a.work, name)
        os.makedirs(d, exist_ok=True)
        bv = os.path.join(d, "bvec")
        np.savetxt(bv, vec, fmt="%.9g")
        run(["dtifit", "-k", nii, "-o", os.path.join(d, "dti"), "-m", mask, "-r", bv, "-b", bval, *extra])
        print("dtifit", name, "完了")


def cmd_fsl_nifti(a):
    """UCSF-PDGM など、配布が NIfTI・bval・bvec の実症例用。FSL 側は元データだけから作るので、DICOM 化と勾配方向の写しの検査になる。"""
    import nibabel as nib

    for sub in ("nii", "ols", "wls", "ols_flipx", "ols_swapxy"):
        shutil.rmtree(os.path.join(a.work, sub), ignore_errors=True)
    for f in glob.glob(os.path.join(a.work, "b0*")):
        os.remove(f)
    os.makedirs(a.work, exist_ok=True)
    img = nib.load(a.nii)
    b0 = np.asarray(img.dataobj[..., 0], np.float32)
    nib.save(nib.Nifti1Image((b0 > 0).astype(np.uint8), img.affine), os.path.join(a.work, "b0_brain_mask.nii"))
    mask = os.path.join(a.work, "b0_brain_mask.nii")
    v = np.loadtxt(a.bvec)
    assert v.shape[0] == 3 and v.shape[1] == np.loadtxt(a.bval).shape[0] == img.shape[3], (v.shape, img.shape)
    variants = {"ols": (v, []), "wls": (v, ["--wls"]), "ols_flipx": (v * np.array([[-1], [1], [1]]), []), "ols_swapxy": (v[[1, 0, 2]], [])}
    for name, (vec, extra) in variants.items():
        d = os.path.join(a.work, name)
        os.makedirs(d, exist_ok=True)
        bv = os.path.join(d, "bvec")
        np.savetxt(bv, vec, fmt="%.9g")
        run(["dtifit", "-k", a.nii, "-o", os.path.join(d, "dti"), "-m", mask, "-r", bv, "-b", a.bval, *extra])
        print("dtifit", name, "完了")


# ---------------------------------------------------------------- 共通
def load_series(folder):
    """保存した派生シリーズ（1 本）→ 値 [k, j, i]（背景は NaN）と、画素 → LPS の写像。"""
    import pydicom

    items = []
    for f in sorted(glob.glob(os.path.join(folder, "**", "*.dcm"), recursive=True)):
        ds = pydicom.dcmread(f)
        raw = ds.pixel_array.astype(np.float64)
        pad = ds.get("PixelPaddingValue", None)
        val = raw * float(ds.RescaleSlope) + float(ds.RescaleIntercept)
        if pad is not None:
            val[raw == float(pad)] = np.nan
        items.append((int(ds.InstanceNumber), np.array(ds.ImagePositionPatient, float), np.array(ds.ImageOrientationPatient, float), [float(x) for x in ds.PixelSpacing], val))
    items.sort(key=lambda x: x[0])
    nums = [x[0] for x in items]
    assert nums == list(range(1, len(items) + 1)), f"InstanceNumber が 1..N でない: {nums[:5]}"
    iop, ps = items[0][2], items[0][3]
    assert all(np.allclose(x[2], iop) and x[3] == ps for x in items), "IOP・PixelSpacing が揃っていない"
    return {"vals": np.stack([x[4] for x in items]), "ipp": np.stack([x[1] for x in items]), "iop": iop, "ps": ps}


def lps_of(series):
    """全画素の LPS（形 [k, j, i, 3]）。IOP の前 3 つ = 列が進む向き、後ろ 3 つ = 行が進む向き。PixelSpacing = [行間隔, 列間隔]。"""
    nz, ny, nx = series["vals"].shape
    row, col = series["iop"][:3], series["iop"][3:]
    dy, dx = series["ps"]
    i, j = np.meshgrid(np.arange(nx), np.arange(ny))
    plane = i[..., None] * dx * row + j[..., None] * dy * col  # [j, i, 3]
    return series["ipp"][:, None, None, :] + plane[None]


def load_nii(path):
    import nibabel as nib

    img = nib.load(path)
    return np.asarray(img.dataobj, dtype=np.float64), img.affine


def to_nii_vox(lps, aff):
    """LPS（[..., 3]）→ NIfTI の画素（実数）。NIfTI の世界は RAS。"""
    ras = np.stack([-lps[..., 0], -lps[..., 1], lps[..., 2]], -1)
    inv = np.linalg.inv(aff)
    return ras @ inv[:3, :3].T + inv[:3, 3]


def v1_to_lps(v1, aff):
    """dtifit の V1（FSL の画素軸。向きが neurological（det > 0）なら x を反転して持つ）→ LPS。符号は意味を持たない。"""
    m = aff[:3, :3]
    r = m / np.linalg.norm(m, axis=0)
    v = v1.copy()
    if np.linalg.det(m) > 0:
        v[..., 0] *= -1
    ras = v @ r.T
    return np.stack([-ras[..., 0], -ras[..., 1], ras[..., 2]], -1)


def angle_deg(a, b):
    na, nb = np.linalg.norm(a, axis=-1), np.linalg.norm(b, axis=-1)
    d = np.abs((a * b).sum(-1)) / (na * nb)
    return np.degrees(np.arccos(np.clip(d, 0, 1)))


def fsl_dir(work, method):
    return os.path.join(work, {"ols": "ols", "wls": "wls", "flipx": "ols_flipx", "swapxy": "ols_swapxy"}[method])


def align(series, aff, shape):
    """保存した派生シリーズの全画素を NIfTI の画素へ対応づける。検査: 整数に近い・重ならない・範囲内。"""
    vox = to_nii_vox(lps_of(series), aff)
    r = np.rint(vox)
    resid = np.abs(vox - r).max()
    idx = r.astype(int)
    inside = ((idx >= 0) & (idx < np.array(shape))).all(-1)
    flat = np.ravel_multi_index(tuple(idx[inside].T), shape)
    return {"idx": idx, "inside": inside, "resid": float(resid), "unique": bool(len(np.unique(flat)) == len(flat)), "n": int(inside.size), "n_inside": int(inside.sum())}


# ---------------------------------------------------------------- prep
def cmd_prep(a):
    fa_s = load_series(a.saved_fa)
    fa_w, aff = load_nii(os.path.join(a.work, "wls", "dti_FA.nii"))
    mask = load_nii(os.path.join(a.work, "b0_brain_mask.nii"))[0] > 0
    al = align(fa_s, aff, fa_w.shape)
    print(f"対応づけ: 画素 {al['n']}、範囲内 {al['n_inside']}、整数からの最大のずれ {al['resid']:.2e} 画素、重なり無し {al['unique']}")
    rng = np.random.default_rng(a.seed)
    nz, ny, nx = fa_s["vals"].shape
    idx = al["idx"]
    cand = {name: [] for name, _, _ in STRATA}
    for k in range(nz):
        for j in range(ny):
            for i in range(nx):
                if not al["inside"][k, j, i] or np.isnan(fa_s["vals"][k, j, i]):
                    continue
                p = tuple(idx[k, j, i])
                if not mask[p]:
                    continue
                f = fa_w[p]
                for name, lo, hi in STRATA:
                    if lo <= f < hi:
                        cand[name].append((i, j, k))
    sample = []
    for name, _, _ in STRATA:
        c = cand[name]
        pick = rng.choice(len(c), size=min(a.per_stratum, len(c)), replace=False) if c else []
        print(f"  層 {name}: 候補 {len(c)} 画素、標本 {len(pick)}")
        sample += [{"stratum": name, "i": int(c[q][0]), "j": int(c[q][1]), "k": int(c[q][2])} for q in pick]
    json.dump({"alignment": {k: v for k, v in al.items() if k != "idx" and k != "inside"}, "dims": [nx, ny, nz], "sample": sample}, open(a.out, "w"), indent=1)


# ---------------------------------------------------------------- compare
def stats_pair(x, y):
    d = x - y
    ad = np.abs(d)
    return {"n": int(x.size), "corr": float(np.corrcoef(x, y)[0, 1]) if x.size > 2 else None, "mean_diff": float(d.mean()), "sd_diff": float(d.std()), "p95": float(np.percentile(ad, 95)), "p99": float(np.percentile(ad, 99)), "max": float(ad.max())}


def cmd_compare(a):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    W = a.work
    fa_s, md_s = load_series(a.saved_fa), load_series(a.saved_md)
    fa_o, aff = load_nii(os.path.join(W, "ols", "dti_FA.nii"))
    shape = fa_o.shape
    mask = load_nii(os.path.join(W, "b0_brain_mask.nii"))[0] > 0
    al = align(fa_s, aff, shape)
    assert al["unique"] and al["inside"].all() and al["resid"] < 1e-3, al
    # FA と MD は同じ格子（同じ IPP）であること
    assert np.allclose(fa_s["ipp"], md_s["ipp"]) and np.allclose(fa_s["iop"], md_s["iop"])
    idx = al["idx"].reshape(-1, 3)
    flat = np.ravel_multi_index(tuple(idx.T), shape)
    P = {"fa": np.full(shape, np.nan), "md": np.full(shape, np.nan)}
    P["fa"].ravel()[flat] = fa_s["vals"].ravel()
    P["md"].ravel()[flat] = md_s["vals"].ravel()
    F = {m: {"fa": load_nii(os.path.join(fsl_dir(W, m), "dti_FA.nii"))[0], "md": load_nii(os.path.join(fsl_dir(W, m), "dti_MD.nii"))[0], "v1": load_nii(os.path.join(fsl_dir(W, m), "dti_V1.nii"))[0]} for m in METHODS}
    valid = mask & np.isfinite(P["fa"]) & np.isfinite(P["md"])
    res = {"coverage": {"fsl_mask": int(mask.sum()), "plugin_valid_in_mask": int(valid.sum()), "mask_not_computed_by_plugin": int((mask & ~np.isfinite(P["fa"])).sum()), "plugin_computed_outside_mask": int((np.isfinite(P["fa"]) & ~mask).sum())}, "alignment": {k: v for k, v in al.items() if k not in ("idx", "inside")}}
    strat_of = F["wls"]["fa"]
    pairs = [("plugin", "wls"), ("plugin", "ols"), ("ols", "wls"), ("plugin", "flipx"), ("plugin", "swapxy")]
    get = lambda who, key: P[key] if who == "plugin" else F[who][key]  # noqa: E731
    res["volume"] = {}
    for key in ("fa", "md"):
        for p, q in pairs:
            for name, lo, hi in [("all", -1, 9)] + STRATA:
                sel = valid & (strat_of >= lo) & (strat_of < hi)
                res["volume"].setdefault(key, {}).setdefault(f"{p}-vs-{q}", {})[name] = stats_pair(get(p, key)[sel], get(q, key)[sel])
    # 主方向（標本）
    pr = json.load(open(a.probes))
    smp = pr["samples"]
    ang = {f"{p}-vs-{q}": [] for p, q in pairs}
    strat = []
    fa_probe_diff, md_probe_diff = [], []
    for s in smp:
        i, j, k = s["i"], s["j"], s["k"]
        p = tuple(al["idx"][k, j, i])
        strat.append(s["stratum"])
        e1 = np.array(s["e1"], float)  # LPS
        fa_probe_diff.append(s["fa"] - P["fa"][p])
        md_probe_diff.append(s["md"] - P["md"][p])
        v = {m: v1_to_lps(F[m]["v1"][p][None], aff)[0] for m in METHODS}
        v["plugin"] = e1
        for a_, b_ in pairs:
            ang[f"{a_}-vs-{b_}"].append(float(angle_deg(v[a_], v[b_])))
    strat = np.array(strat)
    res["direction"] = {}
    for key, vals in ang.items():
        vals = np.array(vals)
        res["direction"][key] = {}
        for name in ["all"] + [n for n, _, _ in STRATA]:
            sel = np.ones(len(vals), bool) if name == "all" else strat == name
            if sel.sum() == 0:
                continue
            v = vals[sel]
            res["direction"][key][name] = {"n": int(sel.sum()), "median": float(np.median(v)), "p95": float(np.percentile(v, 95)), "max": float(v.max())}
    # 正例: 同じ出力どうしの比較は差 0（比較の部分自体が正しく動いていること）
    res["self"] = stats_pair(F["ols"]["fa"][valid], F["ols"]["fa"][valid])
    res["probe_vs_saved"] = {"fa_max_abs": float(np.abs(fa_probe_diff).max()), "md_max_abs": float(np.abs(md_probe_diff).max()), "n": len(smp)}
    # 判定: プラグイン対 WLS の p95 が OLS 対 WLS の p95 以下（比 ≤ 1）。負例は同じ判定で「落ちる」ことを見る。
    verdict = {}
    for ctrl in ("wls", "flipx", "swapxy"):
        for key in ("fa", "md"):
            for name in [n for n, _, _ in STRATA]:
                ratio = res["volume"][key][f"plugin-vs-{ctrl}"][name]["p95"] / res["volume"][key]["ols-vs-wls"][name]["p95"]
                verdict[f"{key}:{name}:plugin-vs-{ctrl}"] = {"ratio": ratio, "within": bool(ratio <= 1.0)}
        for name in [n for n, _, _ in STRATA]:
            d = res["direction"]
            if name in d[f"plugin-vs-{ctrl}"]:
                ratio = d[f"plugin-vs-{ctrl}"][name]["p95"] / d["ols-vs-wls"][name]["p95"]
                verdict[f"angle:{name}:plugin-vs-{ctrl}"] = {"ratio": ratio, "within": bool(ratio <= 1.0)}
    res["verdict"] = verdict
    # 解剖の確認: 脳梁（正中の FA が高い画素）の V1 は左右（LPS の x）向き
    cc = mask & (F["wls"]["fa"] > 0.7)
    cx = v1_to_lps(F["wls"]["v1"][cc], aff)
    res["anatomy"] = {"n_fa_gt_0.7": int(cc.sum()), "dominant_axis_fraction": {ax: float((np.abs(cx).argmax(-1) == n).mean()) for n, ax in enumerate("xyz")}}
    # 脳梁の領域（幾何だけで決める。脳マスクの重心から正中 ±6 mm・前後 ±40 mm・上下 −5〜+25 mm）の FA > 0.45 の画素。全脳の FA > 0.7 は腫瘍や他の束が混ざり、脳梁に限らない。
    ijk = np.argwhere(mask)
    ras = ijk @ aff[:3, :3].T + aff[:3, 3]
    lps = np.stack([-ras[:, 0], -ras[:, 1], ras[:, 2]], 1)
    c = lps.mean(0)
    roi = (np.abs(lps[:, 0] - c[0]) < 6) & (np.abs(lps[:, 1] - c[1]) < 40) & (lps[:, 2] > c[2] - 5) & (lps[:, 2] < c[2] + 25)
    sel = tuple(ijk[roi].T)
    hi = F["wls"]["fa"][sel] > 0.45
    cr = v1_to_lps(F["wls"]["v1"][tuple(np.array(sel)[:, hi])], aff)
    res["anatomy_cc_roi"] = {"n": int(hi.sum()), "dominant_axis_fraction": {ax: float((np.abs(cr).argmax(-1) == n).mean()) for n, ax in enumerate("xyz")}}
    json.dump(res, open(a.out, "w"), indent=1, ensure_ascii=False)

    # 画像
    os.makedirs(a.figdir, exist_ok=True)
    plt.rcParams["font.family"] = ["Noto Sans CJK JP", "sans-serif"]
    sel = valid
    fig, ax = plt.subplots(2, 3, figsize=(15, 9))
    for c, key, lim in ((0, "fa", (0, 1)), (1, "md", (0, 3e-3))):
        for r, who in enumerate(("wls", "ols")):
            h = ax[r][c].hexbin(get(who, key)[sel], P[key][sel], gridsize=90, bins="log", extent=lim + lim, cmap="viridis")
            ax[r][c].plot(lim, lim, "r-", lw=0.7)
            ax[r][c].set_xlabel(f"FSL dtifit{' --wls' if who == 'wls' else ''} {key.upper()}")
            ax[r][c].set_ylabel(f"プラグイン {key.upper()}")
            st = res["volume"][key][f"plugin-vs-{who}"]["all"]
            ax[r][c].set_title(f"{key.upper()}: r={st['corr']:.5f}、差の平均 {st['mean_diff']:.2e}、p95 {st['p95']:.2e}")
    for r, key in enumerate(("fa", "md")):
        d = P[key][sel] - F["wls"][key][sel]
        ax[0][2].hist(d, bins=200, range=(-0.02, 0.02), alpha=0.6, label="FA: プラグイン − WLS") if key == "fa" else None
        d2 = F["ols"][key][sel] - F["wls"][key][sel]
        ax[0][2].hist(d2, bins=200, range=(-0.02, 0.02), alpha=0.6, label="FA: OLS − WLS（許容幅）") if key == "fa" else None
    ax[0][2].legend()
    ax[0][2].set_title("FA の差の分布（脳マスク内）")
    for key, lab in (("plugin-vs-wls", "プラグイン対 WLS"), ("ols-vs-wls", "OLS 対 WLS（許容幅）"), ("plugin-vs-flipx", "負例: x 符号反転"), ("plugin-vs-swapxy", "負例: x・y 入れ替え")):
        ax[1][2].hist(ang[key], bins=60, range=(0, 90), alpha=0.5, label=lab)
    ax[1][2].set_xlabel("主方向の角度差（度）")
    ax[1][2].set_title(f"主方向（標本 {len(smp)} 画素）")
    ax[1][2].legend()
    fig.tight_layout()
    fig.savefig(os.path.join(a.figdir, "fsl-compare.png"), dpi=90)
    print("画像:", os.path.join(a.figdir, "fsl-compare.png"))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fsl")
    f.add_argument("--dicom", required=True)
    f.add_argument("--work", required=True)
    f.add_argument("--ref", help="公開の参照（拡張子なしのパス。.nii .bval .bvec）")
    n = sub.add_parser("fsl-nifti")
    n.add_argument("--nii", required=True)
    n.add_argument("--bval", required=True)
    n.add_argument("--bvec", required=True)
    n.add_argument("--work", required=True)
    p = sub.add_parser("prep")
    p.add_argument("--work", required=True)
    p.add_argument("--saved-fa", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--per-stratum", type=int, default=100)
    p.add_argument("--seed", type=int, default=20261222)
    c = sub.add_parser("compare")
    c.add_argument("--work", required=True)
    c.add_argument("--saved-fa", required=True)
    c.add_argument("--saved-md", required=True)
    c.add_argument("--probes", required=True)
    c.add_argument("--out", required=True)
    c.add_argument("--figdir", required=True)
    a = ap.parse_args()
    {"fsl": cmd_fsl, "fsl-nifti": cmd_fsl_nifti, "prep": cmd_prep, "compare": cmd_compare}[a.cmd](a)


if __name__ == "__main__":
    main()
