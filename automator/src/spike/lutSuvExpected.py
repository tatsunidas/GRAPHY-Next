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
