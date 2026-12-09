/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 塗りの ROI の行の［輪郭にする］。輪郭が 1 つでもできたら、重なって直せないので元の塗りを隠す（消さない）。 */
import type { CSSProperties } from "react";
import type { MaskToContoursResult } from "../viewer/viewerCommands";

export function MaskToContourButton({ title, disabled, style, convert, hideSource }: {
  title: string;
  disabled?: boolean;
  style?: CSSProperties;
  /** どのタイルも対象を表示していなければ null。 */
  convert: () => MaskToContoursResult | null;
  hideSource: () => void;
}) {
  return (
    <button
      type="button" title={title} aria-label={title} disabled={disabled} style={style} data-testid="mask-to-contour"
      onClick={(e) => {
        e.stopPropagation();
        const r = convert();
        if (r?.ok && r.created > 0) hideSource();
      }}
    >
      ◯
    </button>
  );
}
