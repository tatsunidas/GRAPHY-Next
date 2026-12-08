"""
画素置換の出力を、make-mask-replace-phantom.py の式と突き合わせる（アプリの実装は使わない）。

    python check-mask-replace.py <出力シリーズのフォルダ> <元のフォルダ> <side> <value> <fill>

各スライスの「元のまま残った画素の数・範囲」と、置換値でも元の値でもない画素の数を JSON で出す。
"""
import glob
import json
import os
import sys

import numpy as np
import pydicom

out_dir, src_dir, side, value, fill = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4]), sys.argv[5]


def values(ds, frame=0):
    a = ds.pixel_array
    a = a[frame] if a.ndim == 3 else a
    slope, intercept = getattr(ds, "RescaleSlope", None), getattr(ds, "RescaleIntercept", None)
    if slope is None:
        t = ds.SharedFunctionalGroupsSequence[0].PixelValueTransformationSequence[0]
        slope, intercept = t.RescaleSlope, t.RescaleIntercept
    return a.astype(np.float64) * float(slope) + float(intercept)


source = {}
for p in glob.glob(os.path.join(src_dir, "*.dcm")):
    ds = pydicom.dcmread(p)
    if "NumberOfFrames" in ds:
        for k in range(int(ds.NumberOfFrames)):
            source[k] = (values(ds, k), ds, k + 1)
    else:
        source[int(ds.InstanceNumber) - 1] = (values(ds), ds, None)

outs = sorted((pydicom.dcmread(p) for p in glob.glob(os.path.join(out_dir, "*.dcm"))), key=lambda d: float(d.ImagePositionPatient[2]))
slices = []
for ds in outs:
    z = int(round(float(ds.ImagePositionPatient[2]) / 2.5))
    src, sds, frame = source[z]
    v = values(ds)
    kept = np.isclose(v, src, atol=0.01)
    replaced = np.isclose(v, value, atol=0.01)
    region = kept if side == "outside" else replaced
    ys, xs = np.nonzero(region)
    ref = ds.SourceImageSequence[0]
    slices.append({
        "z": z,
        "region": int(region.sum()),
        "x": [int(xs.min()), int(xs.max()) + 1] if xs.size else None,
        "y": [int(ys.min()), int(ys.max()) + 1] if ys.size else None,
        "other": int((~kept & ~replaced).sum()),
        "refOk": ref.ReferencedSOPInstanceUID == sds.SOPInstanceUID and (frame is None or int(ref.ReferencedFrameNumber) == frame),
        "positionOk": list(map(float, ds.ImagePositionPatient)) == [0.0, 0.0, 2.5 * z],
    })
first = outs[0]
print(json.dumps({
    "count": len(outs),
    "sopClass": str(first.SOPClassUID),
    "imageType": list(first.ImageType),
    "derivation": str(first.DerivationDescription),
    "description": str(first.SeriesDescription),
    "window": [float(first.WindowCenter), float(first.WindowWidth)] if "WindowCenter" in first else None,
    "padding": "PixelPaddingValue" in first,
    "slices": slices,
}))
