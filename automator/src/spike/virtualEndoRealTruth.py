"""仮想内視鏡の実データ検査（virtualEndoRealCheck.ts）の真値。アプリのコードは使わず、DICOM の画素から直接計算する。

  points <dicom フォルダ> airway|contrast <out.json>
      内腔を軸位のスライスごとの 2D の連結成分でたどり、成分の重心（患者座標 LPS・mm）を経路の点にする。
      airway  : 上のスライスから気管（体の中の空気 < -800 HU・80〜600 mm² の成分が 1 つだけ）を見つけ、分岐（重なる成分が 2 つ）まで下る。
                分かれた 2 つを、それぞれ重なりの大きい成分で下へたどる（成分の重心が成分の中にあるあいだ・最大 8 枚）。
      contrast: いちばん下のスライスで、造影された大きな丸い成分（> 200 HU・200〜2500 mm²・外接矩形の 65 % 以上を占める）の最大のもの
                （上行大動脈）を選び、上へたどる（面積が起点の 30 % を切るまで＝大動脈のあいだ）。
  sample <dicom フォルダ> <in.json: [[x,y,z],…]> <out.json>
      患者座標の点の値（HU）を、線形補間で読む。体積の外は null。

軸位（IOP = 1,0,0,0,1,0）で等間隔のシリーズだけを扱う。そうでなければエラーで止まる。患者の属性は読まない・書かない。
"""
import json
import os
import sys
import warnings

import numpy as np
import pydicom
from scipy import ndimage as ndi

warnings.filterwarnings("ignore")


def load(folder):
    slices = []
    for dp, _, files in os.walk(folder):
        for f in files:
            try:
                ds = pydicom.dcmread(os.path.join(dp, f), force=True)
            except Exception:
                continue
            if getattr(ds, "Modality", "") == "CT" and hasattr(ds, "ImagePositionPatient"):
                slices.append(ds)
    if not slices:
        sys.exit("CT が見つかりません")
    uid = slices[0].SeriesInstanceUID
    slices = [s for s in slices if s.SeriesInstanceUID == uid]
    iop = np.array(slices[0].ImageOrientationPatient, float)
    if np.abs(iop - np.array([1, 0, 0, 0, 1, 0.0])).max() > 1e-4:
        sys.exit(f"軸位でないシリーズ（IOP {iop}）は扱いません")
    slices.sort(key=lambda s: float(s.ImagePositionPatient[2]))
    z = np.array([float(s.ImagePositionPatient[2]) for s in slices])
    dz = np.diff(z)
    if dz.min() <= 0 or dz.max() - dz.min() > 1e-3:
        sys.exit("スライスが等間隔でありません")
    vol = np.stack([s.pixel_array.astype(np.float32) * float(s.RescaleSlope) + float(s.RescaleIntercept) for s in slices])
    ps = np.array(slices[0].PixelSpacing, float)  # [行の間隔, 列の間隔]
    ipp0 = np.array(slices[0].ImagePositionPatient, float)
    return vol, ipp0, ps, float(dz[0]), uid


def centroid(m):
    r, c = np.nonzero(m)
    return float(c.mean()), float(r.mean())


def follow(vol, px, inside, mask, k, step, keep):
    """mask（スライス k）から、隣のスライスで重なりの最も大きい成分を順にたどる。keep(前の面積, 今の面積) が偽になるか、重心が成分の外に出たら止まる。"""
    out = [(k, mask)]
    while 0 <= k + step < vol.shape[0]:
        k += step
        lab, _ = ndi.label(inside(vol[k]))
        near = ndi.binary_dilation(out[-1][1], iterations=2)
        ids = [i for i in np.unique(lab[near]) if i > 0]
        if not ids:
            break
        m = lab == max(ids, key=lambda i: int((near & (lab == i)).sum()))
        cx, cy = centroid(m)
        if not keep(out[-1][1].sum() * px, m.sum() * px) or not m[int(round(cy)), int(round(cx))]:
            break
        out.append((k, m))
    return out


def airway(vol, px):
    def inside(s):
        lab, _ = ndi.label(s < -800)
        border = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
        return (lab > 0) & ~np.isin(lab, border)

    seed = None
    for k in range(vol.shape[0] - 1, -1, -1):
        lab, n = ndi.label(inside(vol[k]))
        ids = [i for i in range(1, n + 1) if 80 <= (lab == i).sum() * px <= 600]
        if len(ids) == 1:
            seed = (k, lab == ids[0])
            break
    if seed is None:
        sys.exit("気管が見つかりません")
    trunk = [seed]
    parts = []
    k = seed[0]
    while k > 0:
        k -= 1
        lab, _ = ndi.label(inside(vol[k]))
        near = ndi.binary_dilation(trunk[-1][1], iterations=2)
        ids = [i for i in np.unique(lab[near]) if i > 0 and (lab == i).sum() * px >= 8]
        if len(ids) == 2:
            parts = [(k, lab == i) for i in ids]
            break
        if len(ids) != 1 or (lab == ids[0]).sum() > 2.5 * trunk[-1][1].sum():
            break
        trunk.append((k, lab == ids[0]))
    if len(parts) != 2:
        sys.exit("気管の分岐が見つかりません")
    branches = [follow(vol, px, inside, m, kk, -1, lambda a, b: 8 <= b <= 400)[:9] for kk, m in parts]
    branches.sort(key=lambda b: centroid(b[-1][1])[0])  # 列の小さい方＝患者の右
    return trunk, branches


def contrast(vol, px):
    inside = lambda s: s > 200
    lab, n = ndi.label(inside(vol[0]))
    best = None
    for i in range(1, n + 1):
        m = lab == i
        a = m.sum() * px
        if not 200 <= a <= 2500:
            continue
        r, c = np.nonzero(m)
        if m.sum() / ((r.max() - r.min() + 1) * (c.max() - c.min() + 1)) > 0.65 and (best is None or a > best[1]):
            best = (m, a)
    if best is None:
        sys.exit("造影された大血管が見つかりません")
    a0 = best[1]
    return follow(vol, px, inside, best[0], 0, 1, lambda a, b: 0.3 * a0 <= b <= 2.5 * a)


def main():
    cmd, folder = sys.argv[1], sys.argv[2]
    vol, ipp0, ps, dz, uid = load(folder)
    px = ps[0] * ps[1]
    world = lambda k, m: [round(ipp0[0] + centroid(m)[0] * ps[1], 3), round(ipp0[1] + centroid(m)[1] * ps[0], 3), round(ipp0[2] + k * dz, 3)]
    if cmd == "points":
        mode, out = sys.argv[3], sys.argv[4]
        if mode == "airway":
            trunk, br = airway(vol, px)
            res = {"trunk": [world(k, m) for k, m in trunk], "right": [world(k, m) for k, m in br[0]], "left": [world(k, m) for k, m in br[1]]}
        else:
            res = {"trunk": [world(k, m) for k, m in contrast(vol, px)]}
        res.update({"seriesUid": str(uid), "pixelSpacing": [float(ps[0]), float(ps[1])], "sliceSpacing": dz, "slices": int(vol.shape[0])})
        json.dump(res, open(out, "w"))
    elif cmd == "sample":
        pts = np.array(json.load(open(sys.argv[3])), float).reshape(-1, 3)
        idx = np.stack([(pts[:, 2] - ipp0[2]) / dz, (pts[:, 1] - ipp0[1]) / ps[0], (pts[:, 0] - ipp0[0]) / ps[1]])
        v = ndi.map_coordinates(vol, idx, order=1, mode="constant", cval=np.nan)
        json.dump([None if not np.isfinite(x) else round(float(x), 2) for x in v], open(sys.argv[4], "w"))
    else:
        sys.exit("points か sample を指定してください")


if __name__ == "__main__":
    main()
