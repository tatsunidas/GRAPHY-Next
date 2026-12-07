#!/usr/bin/env python3
"""GSPS（11.1）の検査。アプリの保存（/api/rois・患者座標 LPS）と、元画像の幾何（pydicom）から画素座標を別経路で
計算し、GSPS の図形・文字・参照と突き合わせる。アプリのコードを通らない計算で期待値を出す。

使い方: python3 -I verify-gsps.py --gsps gsps.dcm --rois rois.json --images <dir（<SOP UID>.dcm を置く）>
出力: JSON {"checks": [{"name","ok","detail"}...]}
"""
import argparse, json, math, os, sys
import pydicom

TOL = 0.01      # 点・線の座標の許容（画素）
BBOX_TOL = 0.6  # 楕円・矩形の外接矩形の許容（画素）


def px(ds, p):
    ipp = [float(v) for v in ds.ImagePositionPatient]
    iop = [float(v) for v in ds.ImageOrientationPatient]
    row, col = iop[0:3], iop[3:6]
    dy, dx = float(ds.PixelSpacing[0]), float(ds.PixelSpacing[1])  # [行間隔, 列間隔]
    d = [p[i] - ipp[i] for i in range(3)]
    x = sum(d[i] * row[i] for i in range(3)) / dx + 0.5
    y = sum(d[i] * col[i] for i in range(3)) / dy + 0.5
    return (x, y)


def near(a, b, tol=TOL):
    return len(a) == len(b) and all(abs(u - v) <= tol for u, v in zip(a, b))


def flat(pts):
    return [c for p in pts for c in p]


def bbox(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gsps", required=True)
    ap.add_argument("--rois", required=True)
    ap.add_argument("--images", required=True)
    a = ap.parse_args()
    checks = []

    def ck(name, ok, detail=None):
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    g = pydicom.dcmread(a.gsps)
    ck("SOP クラスが GSPS（11.1）", str(g.SOPClassUID) == "1.2.840.10008.5.1.4.1.1.11.1", str(g.SOPClassUID))
    ck("Modality が PR", g.Modality == "PR", g.Modality)
    ck("文字コードが ISO_IR 192", str(g.SpecificCharacterSet) == "ISO_IR 192", str(g.SpecificCharacterSet))
    ck("PresentationLUTShape が IDENTITY", g.PresentationLUTShape == "IDENTITY")
    ck("Displayed Area がある", len(g.DisplayedAreaSelectionSequence) == 1)

    per = {}
    for ga in g.GraphicAnnotationSequence:
        refs = ga.ReferencedImageSequence
        ck("注釈 1 項目が画像 1 枚だけを参照", len(refs) == 1, len(refs))
        r = refs[0]
        key = (str(r.ReferencedSOPInstanceUID), int(r.ReferencedFrameNumber) if "ReferencedFrameNumber" in r else None)
        graphics = [(str(o.GraphicType), [float(v) for v in o.GraphicData], str(o.GraphicAnnotationUnits)) for o in getattr(ga, "GraphicObjectSequence", [])]
        texts = [(str(t.UnformattedTextValue), [float(v) for v in t.AnchorPoint]) for t in getattr(ga, "TextObjectSequence", [])]
        per[key] = {"graphics": graphics, "texts": texts}

    series_refs = {str(i.ReferencedSOPInstanceUID) for s in g.ReferencedSeriesSequence for i in s.ReferencedImageSequence}
    ck("参照シリーズの画像に、注釈のある画像がすべて入っている", {k[0] for k in per} <= series_refs, sorted(series_refs))
    ck("図形の単位が PIXEL", all(u == "PIXEL" for v in per.values() for (_, _, u) in v["graphics"]))
    ck("文字に目印（ZWSP）が漏れていない", all("​" not in t for v in per.values() for (t, _) in v["texts"]))

    saved = json.load(open(a.rois))
    rois = saved["rois"] if isinstance(saved, dict) else saved
    imgs = {}
    expected_graphics = {}
    for roi in rois:
        sop = roi["sopInstanceUid"]
        if sop not in imgs:
            imgs[sop] = pydicom.dcmread(os.path.join(a.images, sop + ".dcm"), stop_before_pixels=True)
        ds = imgs[sop]
        frame = roi.get("frame")
        key = (sop, None if frame is None else frame + 1)
        ann = per.get(key)
        tool = roi["tool"]
        ck(f"{tool}: 描いた画像に注釈がある", ann is not None, str(key))
        if ann is None:
            continue
        pts = [px(ds, p) for p in roi["points"]]
        gs = ann["graphics"]
        txt = (roi.get("text") or "").replace("​", "")

        def has_poly(expect):
            return any(t == "POLYLINE" and near(d, flat(expect)) for (t, d, _) in gs)

        n = 0
        if tool == "Length":
            ck("Length: 2 点の折れ線が一致", has_poly(pts[:2]), flat(pts[:2]))
            n = 1
        elif tool == "ArrowAnnotate":
            ck("矢印: 軸（先端→尾）が一致", has_poly(pts[:2]), flat(pts[:2]))
            heads = [d for (t, d, _) in gs if t == "POLYLINE" and len(d) == 6 and near(d[2:4], list(pts[0]))]
            ck("矢印: 矢じりの中央が先端", len(heads) >= 1)
            n = 2
            if txt:
                ck("矢印: 文字が尾の位置に一致", any(t == txt and near(p, list(pts[1])) for (t, p) in ann["texts"]), [t for t, _ in ann["texts"]])
            else:
                ck("文字なしの矢: 尾の位置に文字が無い", not any(near(p, list(pts[1])) for (_, p) in ann["texts"]))
        elif tool in ("GraphyPointROI", "Probe"):
            ck("点: POINT が一致", any(t == "POINT" and near(d, list(pts[0])) for (t, d, _) in gs), list(pts[0]))
            n = 1
        elif tool in ("EllipticalROI", "CircleROI") or tool.startswith("RectangleROI"):
            bb = bbox(pts)
            closed = [d for (t, d, _) in gs if t == "POLYLINE" and len(d) >= 8 and near(d[0:2], d[-2:])]
            ok = any(
                all(abs(u - v) <= BBOX_TOL for u, v in zip(bbox([(d[i], d[i + 1]) for i in range(0, len(d), 2)]), bb))
                for d in closed
            )
            ck(f"{tool}: 閉じた多角形の外接矩形が一致", ok, bb)
            n = 1
        elif tool == "Label":
            ck("ラベル: 文字が位置に一致", any(t == txt and near(p, list(pts[0])) for (t, p) in ann["texts"]), [t for t, _ in ann["texts"]])
            n = 0
        expected_graphics[key] = expected_graphics.get(key, 0) + n

    for key, n in expected_graphics.items():
        ck(f"{key[0][-8:]}: 図形の数が描いたものと一致", len(per[key]["graphics"]) == n, {"gsps": len(per[key]["graphics"]), "expected": n})

    print(json.dumps({"checks": checks}, ensure_ascii=False))
    sys.exit(0 if all(c["ok"] for c in checks) else 1)


if __name__ == "__main__":
    main()
