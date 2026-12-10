"""
保存した肺の SEG と、nifti-ct-to-dicom.py の gt.npy の重なり（葉ごとの Dice）。スライスは患者座標で対応づける。
    python compare-lung-seg-gt.py <保管庫を含むフォルダ> <nifti-ct-to-dicom.py の出力>
"""
import json
import os
import sys

import numpy as np
import pydicom

root, case = sys.argv[1], sys.argv[2]
gt = np.load(os.path.join(case, "gt.npy"))
z = np.array([p[2] for p in json.load(open(os.path.join(case, "case.json")))["positions"]])
NAMES = {"right upper lobe": 1, "right middle lobe": 2, "right lower lobe": 3, "left upper lobe": 4, "left lower lobe": 5}
pred = np.zeros(gt.shape, np.uint8)
found = False
for folder, _, files in os.walk(root):
    for name in files:
        try:
            ds = pydicom.dcmread(os.path.join(folder, name))
            if str(ds.SOPClassUID) != "1.2.840.10008.5.1.4.1.1.66.4":
                continue
        except Exception:
            continue
        found = True
        frames = int(ds.NumberOfFrames)
        bits = np.unpackbits(np.frombuffer(ds.PixelData, np.uint8), bitorder="little")[: frames * ds.Rows * ds.Columns]
        bits = bits.reshape(frames, ds.Rows, ds.Columns)
        codes = {int(s.SegmentNumber): NAMES.get(str(s.SegmentLabel), 9 if "trachea" in str(s.SegmentLabel) else 6) for s in ds.SegmentSequence}
        for i, group in enumerate(ds.PerFrameFunctionalGroupsSequence):
            pos = float(group.PlanePositionSequence[0].ImagePositionPatient[2])
            k = int(np.argmin(np.abs(z - pos)))
            assert abs(z[k] - pos) < 0.1, "スライス位置が合いません"
            pred[k][bits[i] > 0] = codes[int(group.SegmentIdentificationSequence[0].ReferencedSegmentNumber)]
assert found, "SEG がありません"
dice = {}
for name, code in NAMES.items():
    a, b = pred == code, gt == code
    total = int(a.sum() + b.sum())
    dice[name] = round(2 * int((a & b).sum()) / total, 3) if total else None
print(json.dumps({"dice": dice, "airwayVoxels": int((pred == 6).sum()), "tracheaVoxels": int((pred == 9).sum())}))
