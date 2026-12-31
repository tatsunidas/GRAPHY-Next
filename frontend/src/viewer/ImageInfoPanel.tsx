/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { windowSourceLabelKey, type WindowSourceState } from "./windowSource";
import { type ImageInfo, type PixelSample } from "./imageInfo";
import { useI18n } from "../i18n/i18n";

/** 数値整形（桁数指定、未定義は "—"）。 */
function num(v: number | undefined, digits = 2): string {
  return v === undefined || Number.isNaN(v) ? "—" : v.toFixed(digits);
}

/**
 * 右サイドのキャリブレーション情報パネル。
 * 輝度（Modality LUT=Rescale, VOI=Window）/ ボクセルサイズ / FOV / ビット深度・符号 を一覧表示。
 */
export function ImageInfoPanel({
  info,
  sample,
  voi,
  windowSource,
  photometricNote,
}: {
  info: ImageInfo | null;
  sample?: PixelSample | null;
  voi?: { ww: number; wc: number } | null;
  /** 窓の出自（viewer/windowSource.ts）。 */
  windowSource?: WindowSourceState | null;
  /** 画素の形式が理由で表示していないときの短い理由。 */
  photometricNote?: string;
}) {
  const { t } = useI18n();
  if (!info) return null;

  // マウスの画像(OffScreen)座標を小数1桁で。
  const mousePos = sample ? `${sample.fx.toFixed(1)}, ${sample.fy.toFixed(1)}` : "—";

  // ボクセルサイズ = 列間隔 × 行間隔 × スライス奥行き。奥行きの導出元も併記。
  const depthSrc: Record<string, string> = {
    "iop-ipp": t("viewer.info.depth.iopIpp"),
    spacingBetweenSlices: t("viewer.info.depth.sbs"),
    sliceThickness: t("viewer.info.depth.thickness"),
    default: t("viewer.info.depth.default"),
  };
  const voxel =
    info.columnPixelSpacing !== undefined &&
    info.rowPixelSpacing !== undefined &&
    info.sliceSpacing !== undefined
      ? `${num(info.columnPixelSpacing, 3)} × ${num(info.rowPixelSpacing, 3)} × ${num(info.sliceSpacing, 3)} mm`
      : info.sliceSpacing !== undefined
        ? `— × — × ${num(info.sliceSpacing, 3)} mm`
        : "—";
  const voxelDepthNote = info.sliceSpacingSource ? depthSrc[info.sliceSpacingSource] : undefined;

  const pixelSpacing =
    info.columnPixelSpacing !== undefined && info.rowPixelSpacing !== undefined
      ? `${num(info.columnPixelSpacing, 3)} × ${num(info.rowPixelSpacing, 3)} mm`
      : t("viewer.info.notCalibrated");
  const fov =
    info.fovWidthMm !== undefined && info.fovHeightMm !== undefined
      ? `${num(info.fovWidthMm, 1)} × ${num(info.fovHeightMm, 1)} mm`
      : "—";
  const matrix =
    info.columns !== undefined && info.rows !== undefined ? `${info.columns} × ${info.rows}` : "—";
  // ImagePositionPatient(0020,0032): スライス左上画素のワールド座標 [x,y,z](mm, LPS)。
  const ipp = info.imagePositionPatient
    ? `${num(info.imagePositionPatient[0], 1)}, ${num(info.imagePositionPatient[1], 1)}, ${num(info.imagePositionPatient[2], 1)} mm`
    : "—";
  const rescale =
    info.rescaleSlope !== undefined || info.rescaleIntercept !== undefined
      ? `${num(info.rescaleSlope ?? 1, 2)} / ${num(info.rescaleIntercept ?? 0, 2)}`
      : "—";
  // ライブ WW/WL（左ドラッグで変更）があればそれを、無ければ DICOM の初期値を表示。
  // SUV 校正済み(PET)なら SUV 空間で表示する。
  const s = info.suvScale;
  const windowCW = voi
    ? s
      ? `${num(voi.wc * s, 2)} / ${num(voi.ww * s, 2)}`
      : `${num(voi.wc, 0)} / ${num(voi.ww, 0)}`
    : info.windowCenter !== undefined && info.windowWidth !== undefined
      ? s
        ? `${num(info.windowCenter * s, 2)} / ${num(info.windowWidth * s, 2)}`
        : `${num(info.windowCenter, 0)} / ${num(info.windowWidth, 0)}`
      : "—";
  const bits =
    info.bitsStored !== undefined ? `${info.bitsStored} / ${info.bitsAllocated ?? "—"}` : "—";
  const signed =
    info.pixelRepresentation === undefined
      ? "—"
      : info.pixelRepresentation === 1
        ? t("viewer.info.signed")
        : t("viewer.info.unsigned");

  return (
    <div style={panel}>
      <div style={title}>{t("viewer.info.title")}</div>
      <Row label={t("field.modality")} value={info.modality || "—"} />
      {info.modality === "CFM" && (
        <div style={{ textAlign: "right", color: "#d8b25a", fontSize: 11, marginTop: -1 }} data-testid="info-cfm-note">
          {t("viewer.info.cfmNote")}
        </div>
      )}
      <Row label={t("viewer.info.matrix")} value={matrix} />
      <Row label={t("viewer.info.pixelSpacing")} value={pixelSpacing} />
      <Row label={t("viewer.info.sliceThickness")} value={info.sliceThickness !== undefined ? `${num(info.sliceThickness, 2)} mm` : "—"} />
      <Row label={t("viewer.info.fov")} value={fov} />
      <Row label={t("viewer.info.imagePosition")} value={ipp} />
      <Row label={t("viewer.info.voxel")} value={voxel} />
      {voxelDepthNote && (
        <div style={{ textAlign: "right", color: "#9aa6b2", fontSize: 11, marginTop: -1 }}>
          {t("viewer.info.depthBy", { src: voxelDepthNote })}
        </div>
      )}
      {/* XA/XRF: mm/px がどう決まったかを必ず出す（幾何近似なのか装置校正なのか人の校正なのか）。 */}
      {info.xaCalibration && (
        <>
          <Row
            label={t("xa.calib.label")}
            value={t(`xa.calib.source.${info.xaCalibration.source}`)}
          />
          <div style={{ textAlign: "right", color: "#9aa6b2", fontSize: 11, marginTop: -1 }}>
            {info.xaCalibration.provenance}
          </div>
          {info.xaCalibration.tier === "approximate" && (
            <div style={{ textAlign: "right", color: "#d8b25a", fontSize: 11 }}>
              {/* カテーテル校正の勧めは XA/XRF にだけ当てはまる。一般撮影には別の文言を出す。 */}
              {t(
                info.modality === "XA" || info.modality === "RF" || info.modality === "XRF"
                  ? "xa.calib.approximate"
                  : "xa.calib.approximateRadiography",
              )}
            </div>
          )}
          {info.xaCalibration.tier === "uncalibrated" && (
            <div style={{ textAlign: "right", color: "#d8b25a", fontSize: 11 }}>
              {t("xa.calib.uncalibrated")}
              {info.xaCalibration.detectorMmPerPx != null &&
                ` (${t("xa.calib.detector", { v: num(info.xaCalibration.detectorMmPerPx, 3) })})`}
            </div>
          )}
          {info.xaCalibration.warnings.map((w) => (
            <div key={w} style={{ textAlign: "right", color: "#d8b25a", fontSize: 11 }}>
              {t(`xa.calib.warn.${w}`)}
            </div>
          ))}
        </>
      )}
      <div style={divider} />
      <Row label={t("viewer.info.rescale")} value={rescale} />
      {info.modalityLut && (
        <>
          <Row
            label={t("modalityLut.label")}
            value={info.modalityLut.applied ? t("modalityLut.applied", { unit: info.modalityLut.unit || t("modalityLut.noUnit") }) : t("modalityLut.notApplied")}
          />
          {info.modalityLut.reason && (
            <div data-testid="info-modality-lut-reason" style={{ textAlign: "right", color: "#8a5a00", fontSize: 11 }}>
              {t(`modalityLut.reason.${info.modalityLut.reason}`)}
            </div>
          )}
        </>
      )}
      <Row label={t("viewer.info.window")} value={windowCW} />
      {windowSource && <Row label={t("wlSource.label")} value={t(windowSourceLabelKey(windowSource))} />}
      <Row label={t("viewer.info.bits")} value={bits} />
      <Row label={t("viewer.info.pixelRep")} value={signed} />
      <Row label={t("viewer.info.photometric")} value={info.photometricInterpretation || "—"} />
      {photometricNote && (
        <div data-testid="info-pixel-problem" style={{ textAlign: "right", color: "#8a5a00", fontSize: 11 }}>
          {photometricNote}
        </div>
      )}
      {info.suvScale !== undefined && (
        <>
          <div style={divider} />
          <Row label={t("suv.info.type")} value={info.suvUnit || "SUV"} />
          {sample?.suvValue !== undefined && (
            <Row label={t("suv.info.value")} value={`${num(sample.suvValue, 2)} ${info.suvUnit || "SUV"}`} />
          )}
          {info.suvRef && (
            <Row
              label={t("suv.info.ref")}
              value={`${info.suvRef.label} / ${num(info.suvRef.mean, 4)} ${info.suvRef.unit} / n=${info.suvRef.n}`}
            />
          )}
        </>
      )}
      <div style={divider} />
      <Row label={t("viewer.info.mousePos")} value={mousePos} />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={row}>
      <span style={rowLabel}>{label}</span>
      <span style={rowValue}>{value}</span>
    </div>
  );
}

const panel: React.CSSProperties = {
  width: 220,
  flex: "none",
  alignSelf: "stretch",
  padding: "10px 12px",
  background: "#f7f9fb",
  border: "1px solid #e1e7ee",
  borderRadius: 6,
  fontSize: 12,
};
const title: React.CSSProperties = { fontSize: 13, fontWeight: 600, marginBottom: 8, color: "#33404d" };
const row: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 8,
  padding: "3px 0",
  lineHeight: 1.3,
};
const rowLabel: React.CSSProperties = { color: "#6b7785", flex: "none" };
const rowValue: React.CSSProperties = {
  color: "#1a2530",
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  wordBreak: "break-word",
};
const divider: React.CSSProperties = { height: 1, background: "#e1e7ee", margin: "6px 0" };
