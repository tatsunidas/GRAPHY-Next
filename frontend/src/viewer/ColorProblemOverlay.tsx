/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { ImageColorProblem } from "./colorPixelGate";
import { useI18n } from "../i18n/i18n";

type T = ReturnType<typeof useI18n>["t"];

const n = (v: number) => v.toLocaleString("en-US");

export function colorProblemText(t: T, { problem, info }: ImageColorProblem): string {
  const format = info.photometricInterpretation ?? "";
  const size = `${info.columns}×${info.rows}`;
  switch (problem.code) {
    case "length":
      return t("viewer.colorProblem.length", { actual: n(problem.actual), expected: n(problem.expected), format, size });
    case "oddColumns":
      return t("viewer.colorProblem.oddColumns", { format, columns: info.columns ?? 0 });
    case "unsupported":
      return t("viewer.colorProblem.unsupported", { format });
    case "paletteMissing":
      return t("viewer.colorProblem.paletteMissing");
    case "paletteSegmented":
      return t("viewer.colorProblem.paletteSegmented");
    case "paletteLength":
      return t("viewer.colorProblem.paletteLength", { actual: n(problem.actual), entries: n(problem.entries) });
  }
}

/** 画像情報の Photometric の下に添える短い理由。 */
export function colorProblemNote(t: T, { problem }: ImageColorProblem): string {
  return t(problem.code === "length" ? "viewer.colorProblem.note.length" : "viewer.colorProblem.note.other");
}

/** 画像の場所を覆って、表示できない理由を出す。前の画像が残って見えないように不透明にする。 */
export function ColorProblemOverlay({ found }: { found: ImageColorProblem }) {
  const { t } = useI18n();
  return (
    <div style={cover} data-testid="viewer2d-color-problem">
      <div style={heading}>{t("viewer.colorProblem.title")}</div>
      <div>{colorProblemText(t, found)}</div>
      <div style={hint}>{t("viewer.colorProblem.hint")}</div>
    </div>
  );
}

const cover: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
  padding: 16,
  background: "#000",
  color: "#fff",
  textAlign: "center",
  fontSize: 13,
  overflow: "auto",
};
const heading: React.CSSProperties = { color: "#ff8a80", fontSize: 16, fontWeight: 600 };
const hint: React.CSSProperties = { color: "#b8c2cc", fontSize: 12 };
