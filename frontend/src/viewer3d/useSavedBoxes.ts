/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 患者に保存した切り抜きの箱。持ち主は ROI の保存で、3D 窓はこの座標系の箱だけを出す。 */
import { useCallback, useEffect, useState } from "react";
import { onRoiSaved } from "../viewer/roiChangeChannel";
import { getBoxes, loadRois, removeBox, saveBox } from "../viewer/roiSaveStore";
import type { PatientBox } from "../viewer/patientBox";

export interface BoxContext {
  patientKey: string;
  forUid: string;
  studyUid: string;
  seriesUid: string;
}

export function useSavedBoxes(ctx: BoxContext | null) {
  const [, setRevision] = useState(0);
  const refresh = useCallback(async () => {
    if (!ctx) return;
    await loadRois(ctx.patientKey);
    setRevision((n) => n + 1);
  }, [ctx]);

  useEffect(() => {
    void refresh();
    return onRoiSaved((patientKey) => void (patientKey === ctx?.patientKey && refresh()));
  }, [ctx, refresh]);

  return {
    forUid: ctx?.forUid ?? null,
    boxes: ctx ? getBoxes(ctx.patientKey).filter((b) => b.frameOfReferenceUid === ctx.forUid) : [],
    async save(label: string, box: PatientBox): Promise<boolean> {
      if (!ctx) return false;
      const res = await saveBox(ctx.patientKey, {
        ...box,
        frameOfReferenceUid: ctx.forUid,
        id: crypto.randomUUID(),
        label,
        studyUid: ctx.studyUid,
        seriesUid: ctx.seriesUid,
        updatedAt: new Date().toISOString(),
      });
      setRevision((n) => n + 1);
      return res.ok;
    },
    async remove(id: string): Promise<boolean> {
      if (!ctx) return false;
      const res = await removeBox(ctx.patientKey, id);
      setRevision((n) => n + 1);
      return res.ok;
    },
  };
}
