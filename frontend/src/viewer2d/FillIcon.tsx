/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 「塗りつぶし」のアイコン（傾けたバケツと雫）。`on` のときは中身を塗る。色は currentColor。 */
export function FillIcon({ on, size = 14 }: { on: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-fill={on ? "on" : "off"} style={{ display: "block" }}>
      <path d="M11 3 3 11l7 7 8-8-7-7z" />
      {on && <path d="M3.5 11 10 17.5 17 10.5z" fill="currentColor" />}
      <path d="M20.5 14s2 2.6 2 4.2a2 2 0 1 1-4 0c0-1.6 2-4.2 2-4.2z" fill="currentColor" />
    </svg>
  );
}
