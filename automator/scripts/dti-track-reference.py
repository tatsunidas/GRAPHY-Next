#!/usr/bin/env python3
"""DTI ファントムの追跡の参照実装（numpy）。プラグインとは別に書いた実装で、検査の突き合わせに使う。

真値（truth.json のラベルと線維の向き）から理想のテンソル場を作り、決定論的に追跡する
（テンソルの 8 近傍の線形補間、中点法、歩幅 = 画素の半分）。DICOM もプラグインのコードも読まない。

出力（JSON）:
  aggregate … 種・本数・長さ・止まった理由（アプリの表示と突き合わせる）
  bundles   … 束ごとに、本数・長さの中央値・長さが真値の 2 画素以内の本数・別の束へ渡った線の本数（束の形の真値と突き合わせる）

  voi       … 選ばれた線（--seed-roi ならすべての線、--roi なら通る線、どちらも無ければすべての線）の点が入る画素。
               通る線が --voi-min 本以上の画素の数と、束ごとの内訳（真値のラベル）

--bootstrap N --dicom <フォルダ> を付けると、確率的追跡（ワイルドブートストラップ）の参照も出す（prob）:
  ファントムの DICOM から信号を読み（真値のテンソルではなく、雑音の入った信号）、組織（真値のラベル > 0）の画素ごとに、
  重み付き最小二乗（重み S²）で ln S を当てはめ、残差をてこ比で補正し（てこ比が 1 − 1e-6 以上の測定は変えない）、
  ±1（numpy の乱数）を掛けて作り直した信号でテンソルを当てはめ直し、種の点から追跡する。N 回の繰り返しのうち、
  種から出た線のどれかが通った回数を、画素ごとに数える（visits）。乱数は --boot-seed。
  プラグインとは別に書いた実装だが、方式（式）は同じ。確かめられるのは、実装の食い違い（符号・添字・座標）と、通る確率の大きさ。

--seed-roi を付けると、全脳ではなく、その楕円の板の中に種を置く（各画素を各軸 --seed-div 分割した規則的な格子の点のうち、
束の画素にあり、板と楕円の内側にある点。補間した FA が下限未満の点は種にならない）。

使い方:  python3 dti-track-reference.py <truth.json> [--fa 0.2 --angle 45 --min 20 --max 300]
"""
import argparse
import json
import math
import sys

import numpy as np

L1, L23, D_ISO = 1.7e-3, 0.3e-3, 0.8e-3


def load_signals(folder, origin, step_k, shape):
    """ファントムの DICOM（b 値・勾配方向は標準タグ）から、測定ごとのボリューム S[m, k, j, i] と b、LPS の方向を作る。"""
    import glob
    import os

    import pydicom

    nz, ny, nx = shape
    unit = step_k / np.linalg.norm(step_k)
    vols, key_order = {}, []
    for f in sorted(glob.glob(os.path.join(folder, "**", "*"), recursive=True)):
        if not os.path.isfile(f) or not f.lower().endswith(".dcm"):
            continue
        ds = pydicom.dcmread(f)
        b = float(ds[0x0018, 0x9087].value)
        g = tuple(round(float(x), 6) for x in ds[0x0018, 0x9089].value) if (0x0018, 0x9089) in ds else (0.0, 0.0, 0.0)
        k = int(round(((np.array(ds.ImagePositionPatient, float) - origin) @ unit) / np.linalg.norm(step_k)))
        key = (b, g)
        if key not in vols:
            vols[key] = np.zeros((nz, ny, nx))
            key_order.append(key)
        vols[key][k] = ds.pixel_array.astype(float) * float(getattr(ds, "RescaleSlope", 1)) + float(getattr(ds, "RescaleIntercept", 0))
    S = np.stack([vols[k] for k in key_order])
    return S, np.array([k[0] for k in key_order]), np.array([k[1] for k in key_order])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("truth")
    ap.add_argument("--fa", type=float, default=0.2)
    ap.add_argument("--angle", type=float, default=45.0)
    ap.add_argument("--min", type=float, default=20.0)
    ap.add_argument("--max", type=float, default=300.0)
    ap.add_argument("--roi", help="i,j,k,ra,rb: スライス k の面上の、画素 (i,j) を中心とする楕円（半径 mm）。この板（厚み = スライス間隔）を通る線を数える")
    ap.add_argument("--seed-roi", help="i,j,k,ra,rb: この楕円の板の中にだけ種を置く（--roi と同じ書き方）")
    ap.add_argument("--seed-div", type=int, default=1, help="種の密度: 各軸の分割数（1 画素あたり n^3 個）")
    ap.add_argument("--voi-min", type=int, default=1, help="VOI: 通る線がこの本数以上の画素を数える")
    ap.add_argument("--bootstrap", type=int, default=0, help="確率的追跡の繰り返しの回数（0 なら行わない）")
    ap.add_argument("--dicom", help="--bootstrap のとき、ファントムの DICOM のフォルダ")
    ap.add_argument("--boot-seed", type=int, default=1)
    a = ap.parse_args()
    t = json.load(open(a.truth))
    nx, ny, nz = t["dims"]
    ps = float(t["spacing"])
    row, col = np.array(t["iop"][:3]), np.array(t["iop"][3:])
    step_k = np.array(t["sliceStep"])
    origin = np.array(t["ipp0"])
    m = np.stack([row * ps, col * ps, step_k], axis=1)  # index → LPS
    minv = np.linalg.inv(m)
    labels = np.array(t["labels"], np.int16).reshape(nz, ny, nx)
    dirs = np.zeros((nz, ny, nx, 3))
    dirs.reshape(-1, 3)[np.array(t["fiberIndex"])] = np.array(t["fiberDirLps"])
    # 理想のテンソル場（外は NaN）
    ten = np.full((nz, ny, nx, 3, 3), np.nan)
    ten[labels == 1] = D_ISO * np.eye(3)
    fib = labels >= 2
    e = dirs[fib]
    ten[fib] = L23 * np.eye(3) + (L1 - L23) * e[:, :, None] * e[:, None, :]
    valid = labels > 0
    h = ps / 2
    cos_max = math.cos(math.radians(a.angle))

    def sample(p):
        """LPS の点 → (主方向, FA)。画像の外・組織の外は None。"""
        f = minv @ (p - origin)
        r = np.rint(f).astype(int)
        if (r < 0).any() or r[0] >= nx or r[1] >= ny or r[2] >= nz or not valid[r[2], r[1], r[0]]:
            return None
        f0 = np.floor(f).astype(int)
        w = f - f0
        acc, ws = np.zeros((3, 3)), 0.0
        for dk in (0, 1):
            for dj in (0, 1):
                for di in (0, 1):
                    wt = (w[0] if di else 1 - w[0]) * (w[1] if dj else 1 - w[1]) * (w[2] if dk else 1 - w[2])
                    i, j, k = f0[0] + di, f0[1] + dj, f0[2] + dk
                    if wt <= 0 or i < 0 or j < 0 or k < 0 or i >= nx or j >= ny or k >= nz or not valid[k, j, i]:
                        continue
                    acc += wt * ten[k, j, i]
                    ws += wt
        if ws <= 0:
            return None
        ev, vec = np.linalg.eigh(acc / ws)
        md = ev.mean()
        den = (ev ** 2).sum()
        fa = math.sqrt(1.5 * ((ev - md) ** 2).sum() / den) if den > 0 else 0.0
        if ev[2] - ev[1] < 1e-12 * max(abs(ev[2]), 1e-30):  # 等方: 向きが決まらない
            return np.zeros(3), -1.0
        return vec[:, 2], fa

    def walk(p, v, budget):
        pts, length = [], 0.0
        while True:
            if length + h > budget:
                return pts, "length"
            s = sample(p)
            if s is None:
                return pts, "bounds"
            if not s[1] >= a.fa:
                return pts, "fa"
            d1 = s[0] if s[0] @ v >= 0 else -s[0]
            s = sample(p + h / 2 * d1)
            if s is None:
                return pts, "bounds"
            if not s[1] >= a.fa:
                return pts, "fa"
            d2 = s[0] if s[0] @ d1 >= 0 else -s[0]
            if d2 @ v < cos_max:
                return pts, "angle"
            p = p + h * d2
            s = sample(p)
            if s is None:
                return pts, "bounds"
            if not s[1] >= a.fa:
                return pts, "fa"
            pts.append(p)
            length += h
            v = d2

    def label_at(p):
        r = np.rint(minv @ (p - origin)).astype(int)
        return int(labels[r[2], r[1], r[0]])

    roi = [float(x) for x in a.roi.split(",")] if a.roi else None
    roi_pass = 0

    def passes_roi(pts):
        """板の中の点があるか、1 歩で面をまたいだ交点が楕円の中にあるか。"""
        ci, cj, ck, ra, rb = roi
        inside = lambda f: ((f[0] - ci) * ps / ra) ** 2 + ((f[1] - cj) * ps / rb) ** 2 <= 1
        prev = None
        for q in pts:
            f = minv @ (q - origin)
            d = f[2] - ck
            if abs(d) <= 0.5 and inside(f):
                return True
            if prev is not None and prev[1] * d < 0:
                u = prev[1] / (prev[1] - d)
                if inside(prev[0] + u * (f - prev[0])):
                    return True
            prev = (f, d)
        return False

    def seed_points():
        """(種の点, 種のある画素のラベル) を順に返す。"""
        if not a.seed_roi:
            for k in range(nz):
                for j in range(ny):
                    for i in range(nx):
                        if labels[k, j, i] >= 2:  # 等方（FA 0）と外は種にならない
                            yield origin + m @ np.array([i, j, k], float), int(labels[k, j, i])
            return
        ci, cj, ck, ra, rb = [float(x) for x in a.seed_roi.split(",")]
        sub = [(q + 0.5) / a.seed_div - 0.5 for q in range(a.seed_div)]
        for k in range(nz):
            for j in range(ny):
                for i in range(nx):
                    if labels[k, j, i] < 2:
                        continue
                    for dk in sub:
                        for dj in sub:
                            for di in sub:
                                f = np.array([i + di, j + dj, k + dk])
                                if abs(f[2] - ck) <= 0.5 and ((f[0] - ci) * ps / ra) ** 2 + ((f[1] - cj) * ps / rb) ** 2 <= 1:
                                    yield origin + m @ f, int(labels[k, j, i])

    voi_count = np.zeros((nz, ny, nx), int)

    def add_voi(pts):
        seen = set()
        for q in pts:
            r = np.rint(minv @ (q - origin)).astype(int)
            if (r < 0).any() or r[0] >= nx or r[1] >= ny or r[2] >= nz:
                continue
            seen.add((int(r[2]), int(r[1]), int(r[0])))
        for v in seen:
            voi_count[v] += 1

    stops = {"fa": 0, "angle": 0, "bounds": 0, "length": 0}
    lengths, too_short, seeds = [], 0, 0
    truth_len = {k: v["lengthMm"] for k, v in t["bundles"].items()}
    per = {k: {"lines": 0, "crossedToOtherBundle": 0, "withinTwoVoxelsOfTruth": 0, "lengths": []} for k in t["bundles"]}
    for p0, seed_label in seed_points():
        s0 = sample(p0)
        if s0 is None or not s0[1] >= a.fa:
            continue  # 補間した FA が下限未満の点は、種にならない
        seeds += 1
        e1 = s0[0]
        fwd, sf = walk(p0, e1, a.max)
        bwd, sb = walk(p0, -e1, a.max - len(fwd) * h)
        length = (len(fwd) + len(bwd)) * h
        if length < a.min:
            too_short += 1
            continue
        lengths.append(length)
        stops[sf] += 1
        stops[sb] += 1
        lab = str(seed_label)
        b = t["bundles"][lab]
        pts = bwd[::-1] + [p0] + fwd
        # 束の端では、補間で等方の本体へ 1 画素ほど入って止まる。数えるのは「別の束」に入った線。
        if any(label_at(q) not in (1, int(lab)) for q in pts):
            per[lab]["crossedToOtherBundle"] += 1
        if b["shape"] == "arc":
            c, n = np.array(b["centerLps"]), np.array(b["planeNormalLps"])
            rel = p0 - c
            rho = np.linalg.norm(rel - (rel @ n) * n)
            want = math.radians(b["arcDegrees"]) * rho
        else:
            want = b["lengthMm"]
        per[lab]["lines"] += 1
        through = bool(roi) and passes_roi(pts)
        if through:
            roi_pass += 1
        if through or not roi:
            add_voi(pts)
        per[lab]["lengths"].append(length)
        # 束の縁（表面がぎざぎざの画素）の線は途中で外へ出て短くなるので、割合で数える。
        per[lab]["withinTwoVoxelsOfTruth"] += abs(length - want) <= 2 * ps
    for v in per.values():
        ls = v.pop("lengths")
        v["lengthMedianMm"] = float(np.median(ls)) if ls else None
        v["withinTwoVoxelsOfTruth"] = int(v["withinTwoVoxelsOfTruth"])
    for k, v in per.items():
        v["truthLengthMm"] = truth_len[k]
    prob = None
    if a.bootstrap:
        if not a.dicom:
            sys.exit("--bootstrap には --dicom が要ります")
        S, bvals, gs = load_signals(a.dicom, origin, step_k, (nz, ny, nx))
        nm = len(bvals)
        X = np.zeros((nm, 7))
        X[:, 0] = 1
        for q, (c0, c1, f) in enumerate([(0, 0, 1), (1, 1, 1), (2, 2, 1), (0, 1, 2), (0, 2, 2), (1, 2, 2)]):
            X[:, 1 + q] = -bvals * gs[:, c0] * gs[:, c1] * f
        mask = labels > 0
        sig = S[:, mask].T  # (画素, 測定)
        pos = sig > 0
        w = np.where(pos, sig ** 2, 0.0)
        logs = np.log(np.where(pos, sig, 1.0))

        def fit(logsig, w):
            A = np.einsum("vm,mi,mj->vij", w, X, X)
            y = np.einsum("vm,mi,vm->vi", w, X, logsig)
            sc = 1 / np.sqrt(np.einsum("vii->vi", A))
            As = A * sc[:, :, None] * sc[:, None, :]
            xs = np.linalg.solve(As, (y * sc)[..., None])[..., 0]
            return xs * sc, As, sc

        x0, As, sc = fit(logs, w)
        pred = x0 @ X.T
        Xs = X[None] * sc[:, None, :]
        lev = w * np.einsum("vmi,vij,vmj->vm", Xs, np.linalg.inv(As), Xs)
        res = np.where(pos, logs - pred, 0.0)
        near_one = pos & (lev >= 1 - 1e-6)
        adj = np.where(near_one, 0.0, res / np.sqrt(np.clip(1 - lev, 1e-12, None)))
        base_ten, base_valid = ten, valid
        sp_list = [p0 for p0, _ in seed_points()]
        rng = np.random.default_rng(a.boot_seed)
        visits = {}
        lines_total = 0
        for rep in range(a.bootstrap):
            sgn = rng.choice([-1.0, 1.0], size=sig.shape)
            lsb = np.where(pos, pred + sgn * adj, 0.0)
            sb = np.where(pos, np.exp(lsb), 0.0)
            xb, _, _ = fit(np.where(pos, lsb, 0.0), np.where(pos, sb ** 2, 0.0))
            d = xb[:, 1:]
            D = np.zeros((len(d), 3, 3))
            for q, (c0, c1) in enumerate([(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)]):
                D[:, c0, c1] = d[:, q]
                D[:, c1, c0] = d[:, q]
            ok = np.isfinite(D).all(axis=(1, 2))
            ten = np.full((nz, ny, nx, 3, 3), np.nan)
            vb = np.zeros((nz, ny, nx), bool)
            idx = np.argwhere(mask)
            ten[idx[ok, 0], idx[ok, 1], idx[ok, 2]] = D[ok]
            vb[idx[ok, 0], idx[ok, 1], idx[ok, 2]] = True
            valid = vb
            seen_rep = set()
            for p0 in sp_list:
                s0 = sample(p0)
                if s0 is None or not s0[1] >= a.fa:
                    continue
                fwd, _ = walk(p0, s0[0], a.max)
                bwd, _ = walk(p0, -s0[0], a.max - len(fwd) * h)
                if (len(fwd) + len(bwd)) * h < a.min:
                    continue
                lines_total += 1
                for q in bwd + [p0] + fwd:
                    r = np.rint(minv @ (q - origin)).astype(int)
                    if (r >= 0).all() and r[0] < nx and r[1] < ny and r[2] < nz:
                        seen_rep.add((int(r[2]), int(r[1]), int(r[0])))
            for v in seen_rep:
                visits[v] = visits.get(v, 0) + 1
        ten, valid = base_ten, base_valid
        prob = {"reps": a.bootstrap, "seed": a.boot_seed, "linesTotal": lines_total, "seeds": len(sp_list),
                "visits": [[k, j, i, n] for (k, j, i), n in sorted(visits.items())],
                "levFixed": int(near_one.sum()), "voxels": int(mask.sum())}
    out = {
        "prob": prob,
        "params": {"faMin": a.fa, "maxAngleDeg": a.angle, "minLengthMm": a.min, "maxLengthMm": a.max, "stepMm": h},
        "aggregate": {"seeds": seeds, "lines": len(lengths), "tooShort": too_short, "medianMm": float(np.median(lengths)) if lengths else None,
                      "maxMm": float(max(lengths)) if lengths else None, "stops": stops},
        "bundles": per,
        "roi": {"spec": roi, "linesThrough": roi_pass} if roi else None,
        "seeding": {"roi": a.seed_roi, "div": a.seed_div} if a.seed_roi else None,
        "voi": {"minLines": a.voi_min, "voxels": int((voi_count >= a.voi_min).sum()),
                "byLabel": {str(l): int(((voi_count >= a.voi_min) & (labels == l)).sum()) for l in sorted(set(labels.ravel().tolist()))}},
    }
    json.dump(out, sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
