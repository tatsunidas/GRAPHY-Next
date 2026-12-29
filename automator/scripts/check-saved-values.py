"""保存された派生シリーズの実際の値（画素×RescaleSlope＋Intercept）の最小・最大・中央の値を JSON で出す。"""
import glob
import json
import os
import sys

import numpy as np
import pydicom

values = []
slopes = set()
units = set()
types = set()
for f in sorted(glob.glob(os.path.join(sys.argv[1], "*.dcm"))):
    ds = pydicom.dcmread(f)
    raw = np.frombuffer(ds.PixelData, np.int16).reshape(ds.Rows, ds.Columns)
    values.append(raw * float(ds.RescaleSlope) + float(ds.RescaleIntercept))
    slopes.add(float(ds.RescaleSlope))
    units.add(str(ds.get("Units", "")))
    types.add(str(ds.get("RescaleType", "")))
v = np.stack(values)
mid = v[v.shape[0] // 2]
print(json.dumps({"slices": len(values), "min": float(v.min()), "max": float(v.max()),
                  "center": float(mid[mid.shape[0] // 2, mid.shape[1] // 2]), "slope": max(slopes), "units": sorted(units), "rescaleType": sorted(types)}))
