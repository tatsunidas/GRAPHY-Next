/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef } from "react";
import { onMaskSaved } from "../viewer/externalMasks";
import { viewportOfTile } from "../viewer/maskOverlay";
import { restoreMasks } from "../viewer/maskSaveStore";

/** 別の窓（MPR）が保存した塗り ROI を、表示中の同じシリーズのタイルへ読み戻す。 */
export function useExternalMasks(tiles: ReadonlyArray<{ id: string; seriesUid: string }>): void {
  const ref = useRef(tiles);
  ref.current = tiles;
  useEffect(
    () =>
      onMaskSaved(({ patientKey, seriesUid }) => {
        const tile = ref.current.find((x) => x.seriesUid === seriesUid);
        const vp = tile ? viewportOfTile(tile.id) : null;
        if (vp) void restoreMasks(patientKey, vp as unknown as Record<string, unknown>);
      }),
    [],
  );
}
