"""lutModalityCheck.ts の PT-SUV ケース用: SUVbw の係数と、画素の選び出しを、DICOM のタグと生のバイトから独立に導く。

使い方:
  python3 -I lutSuvExpected.py scale <サンプルのディレクトリ>
      → {"scale", "deltaSec", "weightKg", "doseBq", "halfLifeSec", "injTime", "serTime"}
        SUVbw = 体重(g) ÷ 崩壊後の投与量、崩壊後 = 投与量 × 2^(−Δt / 半減期)、Δt = SeriesTime − RadiopharmaceuticalStartTime。
        （DecayCorrection=START のとき。ADMIN などは出力に warn を付けて scale を出さない。）
  python3 -I lutSuvExpected.py pixels <サンプルのディレクトリ> <ファイル名> <scale> <SUV の下限> <SUV の上限> [個数]
      → {"inside": [[col,row,suv]…], "outside": [[col,row,suv]…]}  指定のスライスから、SUV が帯の中・外の画素を、間引いて選ぶ（外は帯から 25% 以上離れたもの）。
画素・患者情報は出力しない（座標と SUV の値だけ）。
"""
import glob, json, os, sys
import numpy as np
import pydicom

def hms(s):
    s = str(s).split(".")[0].rjust(6, "0")
    return int(s[0:2]) * 3600 + int(s[2:4]) * 60 + int(s[4:6])

mode, d = sys.argv[1], sys.argv[2]
files = sorted(glob.glob(os.path.join(d, "*.dcm")))
first = pydicom.dcmread(files[0], stop_before_pixels=True, force=True)
if mode == "scale":
    rp = first.RadiopharmaceuticalInformationSequence[0]
    inj = hms(rp.get("RadiopharmaceuticalStartTime"))
    ser = hms(first.SeriesTime)
    dt = ser - inj
    if dt < 0: dt += 86400
    dose = float(rp.RadionuclideTotalDose); hl = float(rp.RadionuclideHalfLife); w = float(first.PatientWeight)
    out = {"deltaSec": dt, "weightKg": w, "doseBq": dose, "halfLifeSec": hl, "injTime": str(rp.get("RadiopharmaceuticalStartTime")), "serTime": str(first.SeriesTime),
           "decayCorrection": str(first.get("DecayCorrection"))}
    if str(first.get("DecayCorrection")).upper() == "START":
        out["scale"] = (w * 1000.0) / (dose * 2 ** (-dt / hl))
    else:
        out["warn"] = "DecayCorrection が START でない"
    print(json.dumps(out))
elif mode == "pixels":
    f = os.path.join(d, sys.argv[3]); scale = float(sys.argv[4]); lo = float(sys.argv[5]); hi = float(sys.argv[6]); n = int(sys.argv[7]) if len(sys.argv) > 7 else 10
    ds = pydicom.dcmread(f, force=True)
    raw = np.frombuffer(ds.PixelData, dtype="<u2").reshape(int(ds.Rows), int(ds.Columns)).astype(np.float64)
    suv = (raw * float(ds.RescaleSlope) + float(ds.RescaleIntercept)) * scale
    margin = (hi - lo) * 0.25
    # 3×3 の近傍が全部同じ側の画素だけを選ぶ（描画の 3×3 平均が、帯の縁・雑音の隣の画素に引かれないように）
    def nb(a, fn):
        h, w = a.shape
        stack = [a[1 + dy:h - 1 + dy, 1 + dx:w - 1 + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1)]
        out = np.zeros_like(a, dtype=bool)
        out[1:-1, 1:-1] = fn(np.stack(stack))
        return out
    inb = (suv >= lo + margin) & (suv <= hi - margin)
    low = suv < lo - margin
    high = suv > hi + margin
    inside = np.argwhere(nb(inb, lambda st: st.all(axis=0)))
    outside = np.argwhere(nb(low, lambda st: st.all(axis=0)) | nb(high, lambda st: st.all(axis=0)))
    def pick(a):
        if len(a) == 0: return []
        idx = np.linspace(0, len(a) - 1, min(n, len(a))).astype(int)
        return [[int(a[i][1]), int(a[i][0]), float(suv[a[i][0], a[i][1]])] for i in idx]
    print(json.dumps({"inside": pick(inside), "outside": pick(outside), "max": float(suv.max()), "min": float(suv.min())}))


def windows(val, r):
    """各画素の (2r+1)×(2r+1) 近傍の最小・最大（分離可能なシフトで高速に）と、画像の縁（6 画素）を除く有効マスク。"""
    h, w = val.shape
    def sh(a, axis, fn):
        out = a.copy()
        for k in range(1, r + 1):
            for sgn in (-1, 1):
                rolled = np.roll(a, sgn * k, axis=axis)
                out = fn(out, rolled)
        return out
    wmin = sh(sh(val, 0, np.minimum), 1, np.minimum)
    wmax = sh(sh(val, 0, np.maximum), 1, np.maximum)
    valid = np.zeros_like(val, dtype=bool)
    e = max(6, r + 1)
    valid[e:-e, e:-e] = True
    return wmin, wmax, valid

if mode == "pixels2":
    # pixels2 <dir> <file> <frame> <abs|rel|relmirror> <a> <b> [個数]
    # abs: 校正値の帯 [a,b]。rel: そのスライスの [最小,最大] に対する割合の帯。relmirror: rel の帯を左右反転した帯（[1-b,1-a]）。
    f = os.path.join(d, sys.argv[3]); frame = int(sys.argv[4]); kind = sys.argv[5]; a = float(sys.argv[6]); b = float(sys.argv[7]); n = int(sys.argv[8]) if len(sys.argv) > 8 else 10
    ds = pydicom.dcmread(f, force=True)
    rows, cols = int(ds.Rows), int(ds.Columns)
    signed = int(ds.PixelRepresentation) == 1
    raw = np.frombuffer(ds.PixelData, dtype=np.dtype(("<i" if signed else "<u") + str(int(ds.BitsAllocated) // 8)))
    frames = int(ds.get("NumberOfFrames", 1) or 1)
    img = raw.reshape(frames, rows, cols)[frame].astype(np.float64)
    val = img * float(ds.get("RescaleSlope", 1) or 1) + float(ds.get("RescaleIntercept", 0) or 0)
    vmin, vmax = float(val.min()), float(val.max())
    span = vmax - vmin
    if kind == "abs": A, B = a, b
    elif kind == "rel": A, B = vmin + a * span, vmin + b * span
    else: A, B = vmin + (1 - b) * span, vmin + (1 - a) * span
    margin = (B - A) * 0.25
    r = int(sys.argv[9]) if len(sys.argv) > 9 else 2
    wmin, wmax, valid = windows(val, r)
    inside = np.argwhere(valid & (wmin >= A + margin) & (wmax <= B - margin))
    outside = np.argwhere(valid & ((wmax < A - margin) | (wmin > B + margin)))
    def pick(arr):
        if len(arr) == 0: return []
        idx = np.linspace(0, len(arr) - 1, min(n, len(arr))).astype(int)
        return [[int(arr[i][1]), int(arr[i][0]), float(val[arr[i][0], arr[i][1]])] for i in idx]
    print(json.dumps({"inside": pick(inside), "outside": pick(outside), "min": vmin, "max": vmax, "band": [A, B]}))

if mode == "bandsearch":
    # bandsearch <dir> <file> <frame> : そのスライスで、割合の帯 [a,b] のうち、帯の中・外の「近傍 3×3 が全部同じ側」の画素が最も多く取れるもの
    f = os.path.join(d, sys.argv[3]); frame = int(sys.argv[4])
    ds = pydicom.dcmread(f, force=True)
    rows, cols = int(ds.Rows), int(ds.Columns)
    signed = int(ds.PixelRepresentation) == 1
    raw = np.frombuffer(ds.PixelData, dtype=np.dtype(("<i" if signed else "<u") + str(int(ds.BitsAllocated) // 8)))
    frames = int(ds.get("NumberOfFrames", 1) or 1)
    val = raw.reshape(frames, rows, cols)[frame].astype(np.float64) * float(ds.get("RescaleSlope", 1) or 1) + float(ds.get("RescaleIntercept", 0) or 0)
    vmin, span = float(val.min()), float(val.max() - val.min())
    r = int(sys.argv[5]) if len(sys.argv) > 5 else 2
    wmin, wmax, valid = windows(val, r)
    best = None
    for w in (0.04, 0.08, 0.15, 0.3, 0.5):
        a = 0.0
        while a + w <= 1.0001:
            b = a + w
            A, B = vmin + a * span, vmin + b * span
            m = (B - A) * 0.25
            ni = int((valid & (wmin >= A + m) & (wmax <= B - m)).sum())
            no = int((valid & ((wmax < A - m) | (wmin > B + m))).sum())
            score = min(ni, no)
            if best is None or score > best[0]: best = (score, round(a, 4), round(b, 4), ni, no)
            a += 0.02
    print(json.dumps({"score": best[0], "a": best[1], "b": best[2], "inside": best[3], "outside": best[4]}))
