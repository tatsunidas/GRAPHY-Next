/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import { FillIcon } from "./FillIcon";

/**
 * ROI の「塗りつぶし」の切り替えボタン。`value` は親が実際のスタイルから読んだ値で、押した直後はその場で反転して見せる。
 */
export function FillToggle({ value, title, onChange }: { value: boolean; title: string; onChange: (on: boolean) => void }) {
  const [on, setOn] = useState(value);
  useEffect(() => setOn(value), [value]);
  return (
    <button
      type="button" aria-pressed={on} aria-label={title} title={title} data-testid="roi-row-fill"
      style={on ? onStyle : offStyle}
      onClick={(e) => { e.stopPropagation(); const next = !on; setOn(next); onChange(next); }}
    >
      <FillIcon on={on} />
    </button>
  );
}

const offStyle: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, flex: "none", padding: 0,
  border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", color: "#8a96a3", cursor: "pointer", boxSizing: "border-box",
};
const onStyle: React.CSSProperties = { ...offStyle, background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
