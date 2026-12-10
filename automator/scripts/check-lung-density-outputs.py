"""
保存した SEG と SR を pydicom で開き、ファントムの真値と突き合わせる（画面の値を使わない独立の確認）。

    python check-lung-density-outputs.py <保管庫を含むフォルダ> <truth.json>

結果を JSON で出す: [{"ok": bool, "label": str}]
"""
import json
import os
import sys

import numpy as np
import pydicom

root, truth = sys.argv[1], json.load(open(sys.argv[2]))
results = []


def check(ok, label):
    results.append({"ok": bool(ok), "label": label})


segs, srs = [], []
for folder, _, files in os.walk(root):
    for name in files:
        path = os.path.join(folder, name)
        try:
            ds = pydicom.dcmread(path)
            sop = str(ds.SOPClassUID)
        except Exception:
            continue
        if sop == "1.2.840.10008.5.1.4.1.1.66.4":
            segs.append(ds)
        elif sop.startswith("1.2.840.10008.5.1.4.1.1.88."):
            srs.append(ds)


def segment_voxels(ds):
    """セグメント名 → 前景ボクセル数（1 bit の画素を数える）。"""
    frames = int(ds.NumberOfFrames)
    bits = np.unpackbits(np.frombuffer(ds.PixelData, np.uint8), bitorder="little")[: frames * ds.Rows * ds.Columns]
    bits = bits.reshape(frames, -1)
    names = {int(s.SegmentNumber): str(s.SegmentLabel) for s in ds.SegmentSequence}
    out = {n: 0 for n in names.values()}
    for i, group in enumerate(ds.PerFrameFunctionalGroupsSequence):
        number = int(group.SegmentIdentificationSequence[0].ReferencedSegmentNumber)
        out[names[number]] += int(bits[i].sum())
    return out


lung = sum(truth["lungVoxels"].values())
check(len(segs) == 2, "SEG が 2 件（実際 %d）" % len(segs))
for ds in segs:
    v = segment_voxels(ds)
    if "right lung" in v:
        check(v["right lung"] == truth["lungVoxels"]["right"], "SEG 右肺 %d ボクセル = 真値 %d" % (v["right lung"], truth["lungVoxels"]["right"]))
        check(v["left lung"] == truth["lungVoxels"]["left"], "SEG 左肺 %d ボクセル = 真値 %d" % (v["left lung"], truth["lungVoxels"]["left"]))
        check(v.get("trachea (excluded)", 0) > 0, "SEG に気管のセグメントがある")
    else:
        got = sum(v.values())
        want = round(truth["laaPercent"]["<"] * lung / 100)
        check(got == want, "SEG 低吸収域 %d ボクセル = 真値 %d" % (got, want))


def walk(item):
    for child in getattr(item, "ContentSequence", []):
        yield child
        yield from walk(child)


def name_of(item):
    return str(item.ConceptNameCodeSequence[0].CodeMeaning) if "ConceptNameCodeSequence" in item else ""


check(len(srs) == 1, "SR が 1 件（実際 %d）" % len(srs))
if srs:
    values, texts, group = [], [], None
    for item in walk(srs[0]):
        if item.ValueType == "TEXT":
            texts.append(str(item.TextValue))
            if name_of(item) == "Tracking Identifier":
                group = str(item.TextValue)
        if item.ValueType == "NUM":
            quantity = [str(c.TextValue) for c in walk(item) if c.ValueType == "TEXT" and name_of(c) == "Quantity Name"]
            values.append((group, " ".join([name_of(item)] + quantity), float(item.MeasuredValueSequence[0].NumericValue)))
    text = "\n".join(texts)

    def has(g, meaning, value, tol):
        # 本体の SR は数値を小数 2 桁程度に丸めて書く
        return any(x == g and meaning in m and abs(v - value) <= tol for x, m, v in values)

    check(has("lung all", "LAA", truth["laaPercent"]["<"], 0.0051), "SR 全肺 LAA%% = 真値 %.3f" % truth["laaPercent"]["<"])
    check(has("lung right", "LAA", truth["laaPercent"]["right<"], 0.0051), "SR 右肺 LAA%% = 真値 %.3f" % truth["laaPercent"]["right<"])
    check(has("lung left", "LAA", truth["laaPercent"]["left<"], 0.0051), "SR 左肺 LAA%% = 真値 %.3f" % truth["laaPercent"]["left<"])
    check(has("lung all", "Volume", truth["volumeMl"]["all"], 0.0051), "SR 全肺の容積 = 真値 %.2f mL" % truth["volumeMl"]["all"])
    check(has("visual emphysema score", "score", 11, 0), "SR に視覚スコア 11")
    check("Perc15 -850 HU" in text, "SR の所見文に Perc15")
    check("not for diagnosis" in text, "SR に研究用の注記")

print(json.dumps(results, ensure_ascii=False))
