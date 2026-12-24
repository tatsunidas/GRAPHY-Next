"""
腫瘍との関係の検査の独立の参照（プラグインの外）。numpy のみ（mask モードは nibabel・scipy も使う）。

  tumor-reference.py mask <tck> <腫瘍の nii.gz> <ラベル（カンマ区切り）> <margin_mm>
      実症例用（正解の変換が無い）。tck（装置座標 RAS）の点を、腫瘍マスクの格子へヘッダーの座標のまま（位置合わせなし）写し、
      異方性の距離変換（scipy）で線ごとの最短距離を出す。本数と体積は厳密、通る・近いの本数は「ヘッダー座標どうし」の計測値で、
      DTI と T1 が同じ座標系でなければ位置合わせ後のプラグインの値とは一致しない。

  tumor-reference.py lines <tck> <truth.json> <sphere.json> <margin_mm>
      保存した tck（装置座標 RAS）を LPS に直し、DTI → 擬似 T1 の正解の変換 T で写して、球（中心・半径は sphere.json）との
      最短距離（解析式 |p − c| − r）を線ごとに求める。T を掛けない値（位置合わせを外した負例）も出す。
      格子の量子化（点を最近のボクセル中心へ丸める 0.87 mm、球のボクセル化 0.87 mm）の幅を使って、本数の下限・上限を JSON で出す。
  tumor-reference.py colors <png> <x0,y0,x1,y1>
      画像の範囲内の、通る線の色（赤紫）・近い線の色（黄）の帯に入る画素の数を出す。
"""
import json
import struct
import sys

import numpy as np

HALF_DIAG = 3 ** 0.5 / 2  # 1 mm のボクセルの中心から角までの距離


def read_tck(path):
    data = open(path, "rb").read()
    head_end = data.index(b"\nEND\n") + 5
    head = data[:head_end].decode("latin1")
    off = int([l for l in head.split("\n") if l.startswith("file:")][0].split()[-1])
    arr = np.frombuffer(data[off:], dtype="<f4").reshape(-1, 3)
    lines, cur = [], []
    for p in arr:
        if np.isinf(p[0]):
            break
        if np.isnan(p[0]):
            if len(cur) >= 2:
                lines.append(np.array(cur))
            cur = []
        else:
            cur.append(p)
    return lines


def lines_mode(tck, truth, sphere, margin):
    T = np.array(json.load(open(truth))["matrix"]).reshape(4, 4)
    sp = json.load(open(sphere))
    c, r = np.array(sp["centerLps"]), sp["radiusMm"]
    lines = read_tck(tck)
    out = {"lines": len(lines), "volumeMlAnalytic": sp["analyticVolumeMl"], "volumeMl": sp["volumeMl"]}
    for name, use_T in (("registered", True), ("unregistered", False)):
        mins = []
        for l in lines:
            p = np.stack([-l[:, 0], -l[:, 1], l[:, 2]], axis=1)  # RAS → LPS
            if use_T:
                p = p @ T[:3, :3].T + T[:3, 3]
            mins.append(float(np.min(np.linalg.norm(p - c, axis=1)) - r))
        m = np.array(mins)
        q = 2 * HALF_DIAG  # 点の丸め + 球のボクセル化
        out[name] = {
            "throughLo": int((m <= -HALF_DIAG).sum()), "throughHi": int((m <= HALF_DIAG).sum()),
            "withinLo": int((m <= margin - q).sum()), "withinHi": int((m <= margin + q).sum()),
            "nearest": float(max(m.min(), 0.0)),
        }
    return out


def mask_mode(tck, nii, labels, margin):
    import nibabel as nib
    from scipy.ndimage import distance_transform_edt
    img = nib.load(nii)
    data = np.asarray(img.dataobj)
    mask = np.isin(data, [int(v) for v in labels.split(",")])
    vox = np.linalg.norm(img.affine[:3, :3], axis=0)
    dist = distance_transform_edt(~mask, sampling=vox)
    inv = np.linalg.inv(img.affine)
    lines = read_tck(tck)
    mins = []
    for l in lines:
        ijk = np.rint(l @ inv[:3, :3].T + inv[:3, 3]).astype(int)
        ok = (ijk >= 0).all(1) & (ijk < np.array(mask.shape)).all(1)
        mins.append(float(dist[tuple(ijk[ok].T)].min()) if ok.any() else float("inf"))
    m = np.array(mins)
    res = {"throughLo": int((m == 0).sum()), "throughHi": int((m == 0).sum()), "withinLo": int((m <= margin).sum()), "withinHi": int((m <= margin).sum()),
           "nearest": float(m[np.isfinite(m)].min()) if np.isfinite(m).any() else float("nan")}
    return {"lines": len(lines), "volumeMl": float(mask.sum() * np.prod(vox) / 1000), "registered": res, "unregistered": res}


def colors_mode(png, box):
    import matplotlib.image as mi
    im = mi.imread(png)
    if im.dtype != np.uint8:
        im = (im[..., :3] * 255).round().astype(np.uint8)
    x0, y0, x1, y1 = [int(v) for v in box.split(",")]
    sub = im[y0:y1, x0:x1, :3].astype(int)
    r, g, b = sub[..., 0], sub[..., 1], sub[..., 2]
    # 線は細く、縁で背景と混ざるので、色の条件は帯で見る（通る = 赤紫 (255,0,255)、近い = 黄 (255,215,0)）。
    magenta = int(((r > 200) & (b > 200) & (g < 130)).sum())
    yellow = int(((r > 200) & (g > 170) & (b < 110)).sum())
    return {"through": magenta, "near": yellow}


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "mask":
        print(json.dumps(mask_mode(sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5]))))
    elif mode == "lines":
        print(json.dumps(lines_mode(sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5]))))
    else:
        print(json.dumps(colors_mode(sys.argv[2], sys.argv[3])))
