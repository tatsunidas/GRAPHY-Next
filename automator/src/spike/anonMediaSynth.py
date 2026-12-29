# 匿名化した媒体の書き出しの検査用データ（合成）。患者を特定できる値を意図して多くの場所に入れる。
#   python anonMediaSynth.py <出力先> [ffmpeg の実行ファイル]
# pydicom・numpy・Pillow が要る。
import io
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, JPEGBaseline8Bit

out = sys.argv[1]
ffmpeg = sys.argv[2] if len(sys.argv) > 2 else ""
os.makedirs(out, exist_ok=True)
ROOT = "1.2.392.999.88."
SC = "1.2.840.10008.5.1.4.1.1.7"
CT = "1.2.840.10008.5.1.4.1.1.2"
MR = "1.2.840.10008.5.1.4.1.1.4"
US = "1.2.840.10008.5.1.4.1.1.6.1"
SR = "1.2.840.10008.5.1.4.1.1.88.11"
VP = "1.2.840.10008.5.1.4.1.1.77.1.4.1"
A = ("PID-998877", "YAMADA^HANAKO", 1)
B = ("PID-112233", "SUZUKI^TARO", 2)


def base(who, series, instance, modality, sop_class, ts=ExplicitVRLittleEndian):
    pid, name, st = who
    sop = f"{ROOT}{st}.{series}.{instance}"
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = sop
    meta.TransferSyntaxUID = ts
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SpecificCharacterSet = "ISO_IR 100"
    ds.SOPClassUID, ds.SOPInstanceUID = sop_class, sop
    ds.StudyInstanceUID = f"{ROOT}{st}"
    ds.SeriesInstanceUID = f"{ROOT}{st}.{series}"
    ds.PatientName, ds.PatientID = name, pid
    ds.PatientBirthDate, ds.PatientSex, ds.PatientAge, ds.PatientWeight = "19700504", "F", "055Y", "52"
    ds.StudyDate = ds.SeriesDate = ds.ContentDate = "20260315"
    ds.StudyTime = "101500"
    ds.AccessionNumber = "ACC-5551"
    ds.InstitutionName = "Sakura General Hospital"
    ds.StudyDescription = f"exam of {name}"
    ds.SeriesDescription = f"series {series} of {name}"
    ds.StudyID = "1"
    ds.Modality = modality
    ds.SeriesNumber, ds.InstanceNumber = series, instance
    ds.ContentDescription = f"note {pid}"
    ds.add_new(0x00090010, "LO", "ACME")
    ds.add_new(0x00091001, "LO", f"secret {name}")
    return ds


def pixels(ds, arr):
    ds.Rows, ds.Columns = arr.shape
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 8, 8, 7, 0
    ds.WindowCenter, ds.WindowWidth = 128, 256
    ds.PixelData = arr.tobytes()


def phantom(k, size=128):
    y, x = np.mgrid[0:size, 0:size]
    a = np.zeros((size, size), np.uint8)
    a[(x - size / 2) ** 2 + (y - size / 2) ** 2 < (size * 0.4) ** 2] = 110
    a[(x - size / 2 - k) ** 2 + (y - size / 2) ** 2 < (size * 0.1) ** 2] = 230
    return a


def spatial(ds, z):
    ds.ImagePositionPatient = [-64, -64, z]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.PixelSpacing = [1, 1]
    ds.SliceThickness = 3
    ds.FrameOfReferenceUID = ds.StudyInstanceUID + ".9"


def save(ds, name):
    ds.save_as(os.path.join(out, name + ".dcm"), enforce_file_format=True)


# A: CT 8 枚
for i in range(1, 9):
    ds = base(A, 1, i, "CT", CT)
    spatial(ds, i * 3)
    pixels(ds, phantom(i * 2))
    save(ds, f"a-ct-{i}")

# A: JPEG（Exif とコメントに患者名と ID）
for i in range(1, 4):
    ds = base(A, 2, i, "MR", MR, JPEGBaseline8Bit)
    spatial(ds, i * 3)
    pixels(ds, phantom(i * 4))
    buf = io.BytesIO()
    exif = Image.Exif()
    exif[0x013B] = "YAMADA HANAKO"  # Artist
    Image.fromarray(phantom(i * 4)).save(buf, "JPEG", quality=95, exif=exif, comment=b"PID-998877 Sakura")
    frame = buf.getvalue()
    ds.PixelData = encapsulate([frame])
    ds["PixelData"].is_undefined_length = True
    save(ds, f"a-jpg-{i}")


def burned(text):
    img = Image.fromarray(phantom(0, 256))
    ImageDraw.Draw(img).text((8, 8), text, fill=255, font_size=18)
    return np.array(img)


# A: 焼き込みの記録が無い SC（画素に患者名。除く対象）
ds = base(A, 3, 1, "SC", SC)
pixels(ds, burned("YAMADA HANAKO PID-998877"))
save(ds, "a-sc")

# A: 画素の上端に文字がある US（マスクを登録して塗る対象）
ds = base(A, 4, 1, "US", US)
pixels(ds, burned("YAMADA HANAKO PID-998877"))
save(ds, "a-us")

# A: 読影レポート（SR。除く対象）
ds = base(A, 5, 1, "SR", SR)
ds.ValueType = "CONTAINER"
item = Dataset()
item.RelationshipType, item.ValueType = "CONTAINS", "TEXT"
code = Dataset()
code.CodeValue, code.CodingSchemeDesignator, code.CodeMeaning = "121071", "DCM", "Finding"
item.ConceptNameCodeSequence = Sequence([code])
item.TextValue = "Finding for YAMADA HANAKO"
ds.ContentSequence = Sequence([item])
save(ds, "a-sr")

# A: 付帯情報と音声を持つ動画
if ffmpeg:
    mp4 = os.path.join(out, "_v.mp4")
    subprocess.run([ffmpeg, "-y", "-v", "error",
                    "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15",
                    "-f", "lavfi", "-i", "sine=duration=2",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                    "-metadata", "title=YAMADA HANAKO", "-metadata", "comment=PID-998877 Sakura",
                    "-metadata", "creation_time=2026-03-15T10:00:00Z", mp4], check=True)
    ds = base(A, 6, 1, "XC", VP, "1.2.840.10008.1.2.4.102")
    ds.BurnedInAnnotation = "NO"
    ds.Rows, ds.Columns, ds.NumberOfFrames, ds.FrameTime = 240, 320, 30, "66.7"
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 3, "YBR_PARTIAL_420"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation, ds.PlanarConfiguration = 8, 8, 7, 0, 0
    with open(mp4, "rb") as f:
        ds.PixelData = encapsulate([f.read()])
    ds["PixelData"].is_undefined_length = True
    save(ds, "a-video")
    os.remove(mp4)

# B: 2 人目の患者の MR 5 枚
for i in range(1, 6):
    ds = base(B, 1, i, "MR", MR)
    spatial(ds, i * 3)
    pixels(ds, phantom(-i * 3))
    save(ds, f"b-mr-{i}")
