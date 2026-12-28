#!/usr/bin/env python3
"""保管庫から取り出した T1 マップ 2 枚（全部の励起／心電の窓で選んだ励起）を、拍動する合成データの真値と突き合わせる。

使い方: check-mr-recon-cardiac.py <全部の励起の dicom> <選んだ励起の dicom> <管のマスクの .cfl の名前（拡張子なし）> <動く管の番号> <収縮期に写る位置の番号>
- Float Pixel Data を生のバイトで読む。向きは、静止した管（T1 2000 ms 以下）が全部 5% 以内で合う向きを、選んだ励起のマップで決める。
- 動く管の中央値が、選んだ励起では真値の 5% 以内、全部の励起では 5% より外れることを見る。
終了コード: 0 = 全部合格、1 = 失敗あり。最後の行に JSON（管ごとの値）を出す。
"""
import json
import sys

import numpy as np
import pydicom

T1 = [1000, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 3000]
ORIENTATIONS = [
    ("そのまま", lambda a: a), ("転置", lambda a: a.T), ("上下反転", lambda a: a[::-1]), ("左右反転", lambda a: a[:, ::-1]),
    ("180°回転", lambda a: a[::-1, ::-1]), ("転置＋上下反転", lambda a: a.T[::-1]), ("転置＋左右反転", lambda a: a.T[:, ::-1]),
    ("転置＋180°回転", lambda a: a.T[::-1, ::-1]),
]


def read_cfl(base):
    dims = [int(x) for x in open(base + ".hdr").read().split("\n")[1].split()]
    return np.fromfile(base + ".cfl", dtype=np.complex64).reshape([d for d in dims if d > 1], order="F")


def erode(mask, r=1):
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            out &= np.roll(np.roll(mask, dy, 0), dx, 1)
    return out


def load(path):
    ds = pydicom.dcmread(path)
    return ds, np.frombuffer(ds.FloatPixelData, dtype="<f4").reshape(int(ds.Rows), int(ds.Columns))


def medians(img, masks):
    out = {}
    for k in range(1, 11):
        v = img[masks[k]]
        v = v[np.isfinite(v)]
        out[k] = (float(np.median(v)) if v.size else float("nan"), int(v.size), int(masks[k].sum()))
    return out


def main():
    all_path, gated_path, mask_base, move, ghost = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
    fails = []

    def check(ok, label):
        print(f"  [{'ok  ' if ok else 'FAIL'}] {label}")
        if not ok:
            fails.append(label)

    m = read_cfl(mask_base)
    masks = {k: erode(np.abs(m[:, :, k]) > 0.5) for k in range(1, 11)}
    ds_all, img_all = load(all_path)
    ds_gated, img_gated = load(gated_path)
    check(ds_all.SOPInstanceUID != ds_gated.SOPInstanceUID and ds_all.SeriesInstanceUID != ds_gated.SeriesInstanceUID, "2 枚は別のシリーズ")
    check(img_all.shape == img_gated.shape == m.shape[:2], f"画素の数が同じ（{img_all.shape}、{img_gated.shape}、マスク {m.shape[:2]}）")
    check(bool(np.isnan(img_gated).any()) and int(np.isfinite(img_gated).sum()) > 100, f"選んだ励起のマップ: 値のある画素 {int(np.isfinite(img_gated).sum())}、値なし {int(np.isnan(img_gated).sum())}")
    static = [k for k in range(1, 10) if k not in (move, ghost)]
    best = None
    for name, f in ORIENTATIONS:
        med = medians(f(img_gated), masks)
        err = [abs(med[k][0] / T1[k] - 1) for k in static]
        if all(np.isfinite(e) and e <= 0.05 for e in err):
            best = best or (name, f)
    check(best is not None, "選んだ励起のマップで、静止した管（T1 2000 ms 以下）が全部 5% 以内で合う向きがある")
    if best is None:
        return 1
    name, f = best
    print(f"    向き: {name}")
    g = medians(f(img_gated), masks)
    a = medians(f(img_all), masks)
    for k in range(1, 11):
        tag = "動く管" if k == move else "収縮期の位置" if k == ghost else ""
        print(f"    管 {k:2d} 真値 {T1[k]:5d} ms  選んだ励起 {g[k][0]:8.1f}（{g[k][1]}/{g[k][2]} 画素）  全部の励起 {a[k][0]:8.1f}（{a[k][1]}/{a[k][2]} 画素） {tag}")
    eg = g[move][0] / T1[move] - 1
    ea = a[move][0] / T1[move] - 1
    check(abs(eg) <= 0.05, f"選んだ励起: 動く管の T1 が真値 {T1[move]} ms の 5% 以内（{g[move][0]:.1f} ms、{eg * 100:+.1f}%）")
    check(not abs(ea) <= 0.05, f"全部の励起: 動く管の T1 は 5% より外れる（{a[move][0]:.1f} ms、{ea * 100:+.1f}%）")
    check(all(abs(a[k][0] / T1[k] - 1) <= 0.05 for k in static), "全部の励起でも、静止した管は 5% 以内（外れるのは動く管だけ）")
    print(json.dumps({"orientation": name, "gatedMoveMs": g[move][0], "allMoveMs": a[move][0]}, ensure_ascii=False))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
