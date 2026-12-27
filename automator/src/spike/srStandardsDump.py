#!/usr/bin/env python3
"""srStandardsCheck.ts 用: 書き出した SR・SEG のファイルから、規格どおりかを見る属性を JSON で出す。
使い方: python3 -I srStandardsDump.py <file.dcm>"""
import json
import sys

import pydicom


def walk(items, out):
    for it in items:
        vt = it.get("ValueType")
        cn = it.ConceptNameCodeSequence[0] if "ConceptNameCodeSequence" in it else None
        code = (cn.CodeValue, cn.CodingSchemeDesignator) if cn is not None else None
        if vt == "UIDREF" and code == ("112040", "DCM"):
            out["trackingUids"].append(str(it.UID))
        elif vt == "IMAGE":
            r = it.ReferencedSOPSequence[0]
            out["imageRefs"].append({"cls": str(r.ReferencedSOPClassUID), "sop": str(r.ReferencedSOPInstanceUID)})
        elif vt == "SCOORD":
            out["scoords"].append({"type": str(it.GraphicType), "data": [float(x) for x in it.GraphicData]})
        elif vt == "NUM":
            mv = it.MeasuredValueSequence[0]
            u = mv.MeasurementUnitsCodeSequence[0]
            out["nums"].append({"code": [cn.CodeValue, cn.CodingSchemeDesignator], "value": str(mv.NumericValue),
                                "unit": str(u.get("CodeValue", u.get("LongCodeValue"))), "unitMeaning": str(u.CodeMeaning)})
        if "ContentSequence" in it:
            walk(it.ContentSequence, out)


def main(path):
    ds = pydicom.dcmread(path)
    out = {
        "sopClass": str(ds.SOPClassUID), "modality": str(ds.Modality), "sop": str(ds.SOPInstanceUID),
        "manufacturer": str(ds.get("Manufacturer", "")), "model": str(ds.get("ManufacturerModelName", "")),
        "software": str(ds.get("SoftwareVersions", "")), "serial": str(ds.get("DeviceSerialNumber", "")),
        "verification": str(ds.get("VerificationFlag", "")),
        "trackingUids": [], "imageRefs": [], "scoords": [], "nums": [],
        "segTracking": [], "predecessors": [],
    }
    if "ContentSequence" in ds:
        walk(ds.ContentSequence, out)
    for s in ds.get("SegmentSequence", []):
        out["segTracking"].append({"id": str(s.get("TrackingID", "")), "uid": str(s.get("TrackingUID", ""))})
    for p in ds.get("PredecessorDocumentsSequence", []):
        for se in p.ReferencedSeriesSequence:
            for so in se.ReferencedSOPSequence:
                out["predecessors"].append(str(so.ReferencedSOPInstanceUID))
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1])
