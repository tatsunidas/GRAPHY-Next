"""放射線治療の合成データ（CT・RTSTRUCT・RTDOSE・RTPLAN・RTIMAGE。患者情報なし）を作る。
usage: make-rt-phantom.py <出力フォルダ> [contours]
contours は RTSTRUCT の検査用: CT 2 シリーズ（基準座標系は同じ）と、輪郭 5 種の RTSTRUCT だけを作る。
線量は中心 (20, -10, 0) mm・最大 60 Gy・σ = 28 mm のガウス分布（真値は解析式）。
負例として、基準座標系が CT と違う線量と、フレーム間隔が不ぞろいの線量も作る。"""
import copy, sys, os, numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import generate_uid, ExplicitVRLittleEndian
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
STUDY, FOR = generate_uid(), generate_uid()
N, NZ, H, DZ = 128, 40, 2.5, 2.5
ORG = -(N - 1) * H / 2; Z0 = -(NZ - 1) * DZ / 2

def base(sopclass, modality, series, number, desc, sop=None):
    m = FileMetaDataset(); m.MediaStorageSOPClassUID = sopclass
    m.MediaStorageSOPInstanceUID = sop or generate_uid(); m.TransferSyntaxUID = ExplicitVRLittleEndian
    d = FileDataset(None, {}, file_meta=m, preamble=b"\0" * 128)
    d.SOPClassUID, d.SOPInstanceUID = sopclass, m.MediaStorageSOPInstanceUID
    d.SpecificCharacterSet = "ISO_IR 192"
    d.PatientName, d.PatientID = "RT^PHANTOM", "RT-PHANTOM"
    d.StudyInstanceUID, d.StudyDate, d.StudyTime, d.StudyDescription = STUDY, "20261228", "120000", "RT phantom (synthetic)"
    d.Modality, d.SeriesInstanceUID, d.SeriesNumber, d.SeriesDescription = modality, series, number, desc
    return d

def pixels(d, arr, signed):
    d.Rows, d.Columns = arr.shape[-2:]
    d.SamplesPerPixel, d.PhotometricInterpretation = 1, "MONOCHROME2"
    d.BitsAllocated, d.BitsStored, d.HighBit, d.PixelRepresentation = 16, 16, 15, int(signed)
    d.PixelData = arr.tobytes()

yy, xx = np.mgrid[0:N, 0:N] * H + ORG
ct_series, ct_sops = generate_uid(), []
for k in range(NZ):
    z = Z0 + k * DZ
    body = (xx / 135) ** 2 + (yy / 100) ** 2 <= 1
    img = np.where(body, 20, -1000).astype(np.int16)
    for cx, cy, r, hu in ((-65, -5, 38, -780), (65, -5, 38, -780), (0, 55, 17, 700)):
        img[(xx - cx) ** 2 + (yy - cy) ** 2 <= r * r] = hu
    img[(xx - 20) ** 2 + (yy + 10) ** 2 + z ** 2 <= 30 ** 2] = 60
    d = base("1.2.840.10008.5.1.4.1.1.2", "CT", ct_series, 1, "CT planning")
    d.InstanceNumber = k + 1; d.FrameOfReferenceUID = FOR
    d.ImagePositionPatient = [ORG, ORG, z]; d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    d.PixelSpacing = [H, H]; d.SliceThickness = DZ
    d.RescaleSlope, d.RescaleIntercept, d.WindowCenter, d.WindowWidth = 1, 0, 40, 400
    pixels(d, img, True); d.save_as(f"{out}/ct{k:03d}.dcm"); ct_sops.append(d.SOPInstanceUID)

def square(cx, cy, r, z):
    return [(cx - r, cy - r, z), (cx + r, cy - r, z), (cx + r, cy + r, z), (cx - r, cy + r, z)]

if sys.argv[2:] == ["contours"]:
    second = generate_uid()
    for k in range(NZ):
        d = base("1.2.840.10008.5.1.4.1.1.2", "CT", second, 10, "CT second")
        d.InstanceNumber = k + 1; d.FrameOfReferenceUID = FOR
        d.ImagePositionPatient = [ORG, ORG, Z0 + k * DZ]; d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        d.PixelSpacing = [H, H]; d.SliceThickness = DZ
        d.RescaleSlope, d.RescaleIntercept, d.WindowCenter, d.WindowWidth = 1, 0, 40, 400
        pixels(d, np.where((xx / 100) ** 2 + (yy / 130) ** 2 <= 1, 40, -1000).astype(np.int16), True)
        d.save_as(f"{out}/ct2_{k:03d}.dcm")
    ss = base("1.2.840.10008.5.1.4.1.1.481.3", "RTSTRUCT", generate_uid(), 2, "Contour types")
    ss.StructureSetLabel = "TYPES"
    ref = Dataset(); ref.FrameOfReferenceUID = FOR; ss.ReferencedFrameOfReferenceSequence = [ref]
    ss.StructureSetROISequence, ss.ROIContourSequence, ss.RTROIObservationsSequence = [], [], []
    K = NZ // 2; z = Z0 + K * DZ
    rois = (("Donut", [255, 0, 0], [("CLOSEDPLANAR_XOR", square(-30, -20, 30, z)), ("CLOSEDPLANAR_XOR", square(-30, -20, 12, z))]),
            ("Marks", [0, 255, 0], [("POINT", [(40, 30, z)]), ("OPEN_PLANAR", [(20, -50, z), (50, -40, z), (60, -10, z)])]),
            ("Wire", [0, 0, 255], [("OPEN_NONPLANAR", [(0, 0, z), (10, 10, z + 10)])]))
    for num, (name, color, contours) in enumerate(rois, 1):
        a = Dataset(); a.ROINumber, a.ROIName, a.ReferencedFrameOfReferenceUID, a.ROIGenerationAlgorithm = num, name, FOR, "MANUAL"; ss.StructureSetROISequence.append(a)
        rc = Dataset(); rc.ReferencedROINumber, rc.ROIDisplayColor, rc.ContourSequence = num, color, []
        for kind, pts in contours:
            ci = Dataset(); ci.ContourGeometricType, ci.NumberOfContourPoints = kind, len(pts)
            ci.ContourData = [float(v) for p3 in pts for v in p3]
            im = Dataset(); im.ReferencedSOPClassUID, im.ReferencedSOPInstanceUID = "1.2.840.10008.5.1.4.1.1.2", ct_sops[K]; ci.ContourImageSequence = [im]
            rc.ContourSequence.append(ci)
        ss.ROIContourSequence.append(rc)
    ss.save_as(f"{out}/struct_types.dcm")
    print("ok"); sys.exit(0)

# 線量: 中心 (20,-10,0)、最大 60 Gy のガウス
n, h = 64, 3.0; o = (-(n - 1) * h / 2 + 10, -(n - 1) * h / 2)
nz = 34; z0 = -(nz - 1) * 3.0 / 2
gy, gx = np.mgrid[0:n, 0:n] * h
dose = np.stack([60 * np.exp(-(((gx + o[0] - 20) ** 2 + (gy + o[1] + 10) ** 2 + (z0 + 3 * k) ** 2) / (2 * 28 ** 2))) for k in range(nz)])
d = base("1.2.840.10008.5.1.4.1.1.481.2", "RTDOSE", generate_uid(), 3, "RT Dose (synthetic)")
d.FrameOfReferenceUID = FOR; d.ImagePositionPatient = [o[0], o[1], z0]; d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
d.PixelSpacing = [h, h]; d.NumberOfFrames = nz; d.GridFrameOffsetVector = [3.0 * k for k in range(nz)]
d.FrameIncrementPointer = 0x3004000C; d.DoseUnits, d.DoseType, d.DoseSummationType = "GY", "PHYSICAL", "PLAN"
scale = 60 / 60000; d.DoseGridScaling = scale
pixels(d, np.round(dose / scale).astype(np.uint16), False); d.save_as(f"{out}/dose.dcm")

def variant(name, number, desc, **change):
    v = copy.deepcopy(d)  # 浅いコピーだと、書き換えが元と次の負例に残る
    v.SOPInstanceUID = v.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    v.SeriesInstanceUID, v.SeriesNumber, v.SeriesDescription = generate_uid(), number, desc
    for key, value in change.items(): setattr(v, key, value)
    v.save_as(f"{out}/{name}.dcm")

variant("dose_other_for", 6, "Dose other frame of reference", FrameOfReferenceUID=generate_uid())
variant("dose_uneven", 7, "Dose uneven frames", GridFrameOffsetVector=[3.0 * k + (0.5 if k > 5 else 0) for k in range(nz)])
# ガンマの負例: 全点の線量を 10% 高くした線量
variant("dose_scaled", 9, "Dose scaled 110 percent", DoseGridScaling=float(f"{scale * 1.1:.10g}"))

# RTSTRUCT
ss = base("1.2.840.10008.5.1.4.1.1.481.3", "RTSTRUCT", generate_uid(), 2, "Structures")
ss.StructureSetLabel = "PLAN"
ref = Dataset(); ref.FrameOfReferenceUID = FOR; ss.ReferencedFrameOfReferenceSequence = [ref]
ss.StructureSetROISequence, ss.ROIContourSequence, ss.RTROIObservationsSequence = [], [], []
for num, (name, color, c, r) in enumerate((("PTV", [255, 0, 0], (20, -10, 0), 28), ("SpinalCord", [0, 200, 255], (0, 55, 0), 9)), 1):
    a = Dataset(); a.ROINumber, a.ROIName, a.ReferencedFrameOfReferenceUID, a.ROIGenerationAlgorithm = num, name, FOR, "MANUAL"; ss.StructureSetROISequence.append(a)
    rc = Dataset(); rc.ReferencedROINumber, rc.ROIDisplayColor, rc.ContourSequence = num, color, []
    for k in range(NZ):
        z = Z0 + k * DZ
        rr = r if name == "SpinalCord" else (r * r - z * z) ** 0.5 if abs(z) < r else 0
        if rr < 2: continue
        t = np.linspace(0, 2 * np.pi, 48, endpoint=False)
        pts = np.c_[c[0] + rr * np.cos(t), c[1] + rr * np.sin(t), np.full(48, z)]
        ci = Dataset(); ci.ContourGeometricType, ci.NumberOfContourPoints = "CLOSED_PLANAR", 48
        ci.ContourData = [float(f"{v:.3f}") for v in pts.ravel()]
        im = Dataset(); im.ReferencedSOPClassUID, im.ReferencedSOPInstanceUID = "1.2.840.10008.5.1.4.1.1.2", ct_sops[k]; ci.ContourImageSequence = [im]
        rc.ContourSequence.append(ci)
    ss.ROIContourSequence.append(rc)
    ob = Dataset(); ob.ObservationNumber = ob.ReferencedROINumber = num; ob.RTROIInterpretedType = "PTV" if name == "PTV" else "ORGAN"; ob.ROIInterpreter = ""; ss.RTROIObservationsSequence.append(ob)
ss.save_as(f"{out}/struct.dcm")

# RTPLAN
p = base("1.2.840.10008.5.1.4.1.1.481.5", "RTPLAN", generate_uid(), 4, "RT Plan (synthetic)")
p.RTPlanLabel, p.RTPlanGeometry, p.FrameOfReferenceUID = "PHANTOM", "PATIENT", FOR
g = Dataset(); g.FractionGroupNumber, g.NumberOfFractionsPlanned, g.ReferencedBeamSequence = 1, 30, []
p.BeamSequence = []
for num, gantry, mu in ((1, 0, 112.4), (2, 90, 98.7)):
    rb = Dataset(); rb.ReferencedBeamNumber, rb.BeamMeterset = num, mu; g.ReferencedBeamSequence.append(rb)
    b = Dataset(); b.BeamNumber, b.BeamName, b.BeamType, b.RadiationType, b.PrimaryDosimeterUnit = num, f"G{gantry:03d}", "STATIC", "PHOTON", "MU"
    cp = Dataset(); cp.ControlPointIndex, cp.GantryAngle, cp.BeamLimitingDeviceAngle, cp.PatientSupportAngle, cp.NominalBeamEnergy, cp.CumulativeMetersetWeight = 0, gantry, 0, 0, 6, 0
    cp2 = Dataset(); cp2.ControlPointIndex, cp2.CumulativeMetersetWeight = 1, 1
    b.ControlPointSequence, b.FinalCumulativeMetersetWeight = [cp, cp2], 1; p.BeamSequence.append(b)
p.FractionGroupSequence = [g]; p.save_as(f"{out}/plan.dcm")

# RTIMAGE（EPID 風）
r = base("1.2.840.10008.5.1.4.1.1.481.1", "RTIMAGE", generate_uid(), 5, "Portal image (synthetic)")
ry, rx = np.mgrid[0:256, 0:256]
img = (((abs(rx - 128) < 70) & (abs(ry - 128) < 55)) * 30000 + 500).astype(np.uint16)
r.ImageType = ["ORIGINAL", "PRIMARY", "PORTAL"]; r.RTImageLabel = "PORTAL"; r.RTImagePlane = "NORMAL"
r.ImagePlanePixelSpacing = [0.8, 0.8]; r.RadiationMachineSAD, r.RTImageSID, r.GantryAngle = 1000, 1500, 0
pixels(r, img, False); r.save_as(f"{out}/rtimage.dcm")

# 負例: SID の無い RT Image（長さは測れない）
n = copy.deepcopy(r)
n.SOPInstanceUID = n.file_meta.MediaStorageSOPInstanceUID = generate_uid()
n.SeriesInstanceUID, n.SeriesNumber, n.SeriesDescription = generate_uid(), 8, "Portal image no SID"
del n.RTImageSID
n.save_as(f"{out}/rtimage_nosid.dcm")
print("ok")
