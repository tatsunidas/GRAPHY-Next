"""
保存した SEG と SR を pydicom で開き、ファントムの真値と突き合わせる（画面の値を使わない独立の確認）。

    python check-lung-density-outputs.py <保管庫を含むフォルダ> <truth.json> <保存した PDF>

PDF の文字の取り出しに pdftotext（poppler-utils）を使う。

結果を JSON で出す: [{"ok": bool, "label": str}]
"""
import json
import os
import re
import subprocess
import sys
import tempfile

import numpy as np
import pydicom

root, truth = sys.argv[1], json.load(open(sys.argv[2]))
results = []


def check(ok, label):
    results.append({"ok": bool(ok), "label": label})


PATIENT_NAME = "Phantom^LungDensity=肺^模型"
segs, srs, docs = [], [], []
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
        elif sop == "1.2.840.10008.5.1.4.1.1.104.1":
            docs.append(ds)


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
    check(not any(g == "visual emphysema score" for g, _, _ in values) and "visual emphysema" not in text.lower(), "SR に視覚スコアが無い（廃止）")
    check("Perc15 -850 HU" in text, "SR の所見文に Perc15")
    check("not for diagnosis" in text, "SR に研究用の注記")
    check("上葉に低吸収域（検査用の入力）" in text, "SR に読影者の所見")
    check(not any(g.startswith("level ") for g, _, _ in values), "SR に 3 断面の値は無い（廃止）")
    names = [str(i.PersonName) for i in walk(srs[0]) if i.ValueType == "PNAME"]
    names += [str(o.get("VerifyingObserverName", "")) for o in srs[0].get("VerifyingObserverSequence", [])]
    check("検査担当" in "".join(names) + text, "SR に作成者")
    check(str(srs[0].PatientName) == PATIENT_NAME and srs[0].PatientID == "LUNGPHANTOM01", "SR の患者 = 元画像（日本語が化けない）: %s" % srs[0].PatientName)
    check(srs[0].StudyInstanceUID == truth["studyUid"], "SR の検査 UID = 元")


def pdf_text(data):
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(data)
        f.flush()
        out = subprocess.run(["pdftotext", "-layout", f.name, "-"], capture_output=True, text=True, check=True).stdout
    # 作成日時は保存のたびに違う
    return re.sub(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d", "", out)


saved = open(sys.argv[3], "rb").read()
text = pdf_text(saved)
flat = re.sub(r"\s+", "", text)
for want in ["肺模型", "PhantomLungDensity", "LUNGPHANTOM01", "2026-11-01", "1961-02-03", "研究・教育用", "目視未確認",
             "上葉に低吸収域（検査用の入力）", "検査担当"]:
    check(re.sub(r"\s+", "", want) in flat, "PDF の文字に「%s」" % want)
check(re.search(r"施設名\s+記載なし", text), "PDF の無い項目は「記載なし」")
want = "%.1f" % truth["laaPercent"]["<"]
check(re.search(r"全肺\s+%d\s+\d+\s+%s\s" % (round(truth["volumeMl"]["all"]), re.escape(want)), text), "PDF の結果の表の全肺の行（容積と低吸収域 %s %%）" % want)
check("視覚スコア" not in text and "Visual score" not in text, "PDF に視覚スコアの節が無い（廃止）")
gf = "%.3f" % truth["gasFraction"]["all"]
check(re.search(r"全肺\s+%d\s+\d+\s+%s\s.*\s%s\s*$" % (round(truth["volumeMl"]["all"]), re.escape(want), re.escape(gf)), text, re.M),
      "PDF の全肺の行の末尾に Gas Fraction %s（真値 = −平均 HU ÷ 1000）" % gf)

check(len(docs) == 1, "DICOM-PDF が 1 件（取り消した分は無い。実際 %d）" % len(docs))
if docs:
    d = docs[0]
    check(str(d.PatientName) == PATIENT_NAME and d.PatientID == "LUNGPHANTOM01" and d.PatientBirthDate == "19610203",
          "DICOM-PDF の患者 = 元画像: %s" % d.PatientName)
    check(d.StudyInstanceUID == truth["studyUid"] and d.StudyDate == "20261101", "DICOM-PDF の検査 = 元")
    check(d.Modality == "DOC" and d.SeriesDescription.startswith("[Plugin] "), "DICOM-PDF の Modality と接頭辞")
    check(d.MIMETypeOfEncapsulatedDocument == "application/pdf" and d.BurnedInAnnotation == "YES", "DICOM-PDF の種類と焼き込みの申告")
    body = d.EncapsulatedDocument[: int(d.EncapsulatedDocumentLength)]
    check(body[:5] == b"%PDF-" and pdf_text(body) == text, "DICOM-PDF の中身 = 保存した PDF の文字")
    results[-1]["documentSop"] = str(d.SOPInstanceUID)

print(json.dumps(results, ensure_ascii=False))
