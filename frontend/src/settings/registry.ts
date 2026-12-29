/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 環境設定の項目定義（宣言的レジストリ）。
// label/help/options/section.title/category.label は i18n キー（t() で解決）。
// ここにカテゴリ/セクション/フィールドを追加するだけで、ダイアログ右パネルが自動描画する。

import type { TFn } from "../i18n/i18n";
import { DATE_FORMATS, DEFAULT_DATE_FORMAT, DEFAULT_TIME_FORMAT, TIME_FORMATS, sampleDate, sampleTime } from "../i18n/dateFormat";

/** `lut`: 同梱・追加のカラー LUT から選ぶ（空はグレー）。 */
export type FieldType = "toggle" | "text" | "number" | "select" | "color" | "lut";

export interface FieldOption {
  value: string;
  /** i18n キー。 */
  labelKey: string;
  /** 表示名を実行時に組み立てる場合（日付の見本など）。あれば labelKey より優先。 */
  label?: (t: TFn) => string;
}

export interface FieldDef {
  /** 保存キー（名前空間付き推奨: "viewer.invertScroll"）。 */
  key: string;
  /** ラベルの i18n キー。 */
  labelKey: string;
  type: FieldType;
  default: string | number | boolean;
  /** 補足説明の i18n キー（任意）。 */
  helpKey?: string;
  options?: FieldOption[]; // select 用
  min?: number; // number 用
  max?: number; // number 用
  maxLength?: number; // text 用
  /**
   * number 用の刻み。**小数を受ける項目では必ず指定する** —— 既定の step は 1 なので、
   * min が整数でない項目（例 1.05）では 1.5 のような値がブラウザの検証で弾かれる。
   */
  step?: number;
}

export interface SectionDef {
  /** セクション見出しの i18n キー。 */
  titleKey: string;
  fields: FieldDef[];
}

export interface CategoryDef {
  id: string;
  /** カテゴリ名の i18n キー。 */
  labelKey: string;
  icon?: string;
  sections: SectionDef[];
}

// Texture（Radiomics）: ビン系フィールドはファミリー共通なのでヘルパで生成する。
// キーは backend が期待する GRAPHY Property キーに "texture." を付けたもの。
function binFields(fam: string, opts: { delta?: boolean; alpha?: boolean } = {}): FieldDef[] {
  const f: FieldDef[] = [
    { key: `texture.BINCOUNT_${fam}_BOOL`, labelKey: "settings.tex.useBinCount", type: "toggle", default: true },
    { key: `texture.BINCOUNT_${fam}_INT`, labelKey: "settings.tex.binCount", type: "number", default: 16, min: 2, max: 256 },
    { key: `texture.BINWIDTH_${fam}_DOUBLE`, labelKey: "settings.tex.binWidth", type: "number", default: 0, min: 0, max: 100000 },
  ];
  if (opts.delta) f.push({ key: `texture.DELTA_${fam}_DOUBLE`, labelKey: "settings.tex.delta", type: "number", default: 1, min: 1, max: 20 });
  if (opts.alpha) f.push({ key: `texture.ALPHA_${fam}_DOUBLE`, labelKey: "settings.tex.alpha", type: "number", default: 1, min: 0, max: 20 });
  return f;
}
function familyToggle(key: string, labelKey: string, def: boolean): FieldDef {
  return { key: `texture.${key}`, labelKey, type: "toggle", default: def };
}

// Texture（Radiomics 可視化マップ）設定＝GRAPHY RadiomicsSettings の全 62 パラメータをファミリー別に。
const TEXTURE_CATEGORY: CategoryDef = {
  id: "texture",
  labelKey: "settings.cat.texture",
  icon: "🧬",
  sections: [
    {
      titleKey: "settings.sec.tex.computation",
      fields: [{ key: "texture.D3Basis", labelKey: "settings.tex.d3basis", type: "toggle", default: true, helpKey: "settings.tex.d3basis.help" }],
    },
    {
      titleKey: "settings.sec.tex.mask",
      fields: [
        { key: "texture.MASK_LABEL_INT", labelKey: "settings.tex.maskLabel", type: "number", default: 1, min: 1, max: 255 },
        // 既定は空（警告しない）。基準値は文献ごとに違い、根拠のない数を推奨に見せないため。
        {
          key: "texture.SmallRoiWarnVoxels", labelKey: "settings.tex.smallRoiWarn", type: "number", default: "",
          min: 1, step: 1, helpKey: "settings.tex.smallRoiWarn.help",
        },
        {
          key: "texture.SmallRoiWarnPixels2D", labelKey: "settings.tex.smallRoiWarn2d", type: "number", default: "",
          min: 1, step: 1, helpKey: "settings.tex.smallRoiWarn2d.help",
        },
        { key: "texture.RemoveOutliers_BOOL", labelKey: "settings.tex.removeOutliers", type: "toggle", default: false },
        { key: "texture.Sigma_INT", labelKey: "settings.tex.sigma", type: "number", default: 3, min: 1, max: 10 },
        { key: "texture.RangeFiltering_BOOL", labelKey: "settings.tex.rangeFilter", type: "toggle", default: false },
        { key: "texture.ResamplingMin_DOUBLE", labelKey: "settings.tex.rangeMin", type: "number", default: 0, min: -100000, max: 100000 },
        { key: "texture.ResamplingMax_DOUBLE", labelKey: "settings.tex.rangeMax", type: "number", default: 0, min: -100000, max: 100000 },
      ],
    },
    {
      titleKey: "settings.sec.tex.resample",
      fields: [
        { key: "texture.Resampling_BOOL", labelKey: "settings.tex.resample", type: "toggle", default: false },
        { key: "texture.ResamplingX_DOUBLE", labelKey: "settings.tex.resampleX", type: "number", default: 1, min: 0, max: 100 },
        { key: "texture.ResamplingY_DOUBLE", labelKey: "settings.tex.resampleY", type: "number", default: 1, min: 0, max: 100 },
        { key: "texture.ResamplingZ_DOUBLE", labelKey: "settings.tex.resampleZ", type: "number", default: 1, min: 0, max: 100 },
      ],
    },
    {
      titleKey: "settings.sec.tex.families",
      fields: [
        familyToggle("Operational", "settings.tex.fam.operational", true),
        familyToggle("Diagnostics", "settings.tex.fam.diagnostics", true),
        familyToggle("Morphological", "settings.tex.fam.morphological", false),
        familyToggle("LocalIntensity", "settings.tex.fam.localIntensity", true),
        familyToggle("IntensityStats", "settings.tex.fam.intensityStats", true),
        familyToggle("IntensityHistogram", "settings.tex.fam.histogram", true),
        familyToggle("VolumeHistogram", "settings.tex.fam.ivh", true),
        familyToggle("GLCM", "settings.tex.fam.glcm", true),
        familyToggle("GLRLM", "settings.tex.fam.glrlm", true),
        familyToggle("GLSZM", "settings.tex.fam.glszm", true),
        familyToggle("GLDZM", "settings.tex.fam.gldzm", true),
        familyToggle("NGTDM", "settings.tex.fam.ngtdm", true),
        familyToggle("NGLDM", "settings.tex.fam.ngldm", true),
        familyToggle("Fractal", "settings.tex.fam.fractal", true),
        familyToggle("Shape2D", "settings.tex.fam.shape2d", false),
        // GLAM は IBSI の標準特徴ではなく、ROI のボクセル対を全部歩くので他より重い。既定 OFF。
        familyToggle("enableGLAM", "settings.tex.fam.glam", false),
      ],
    },
    { titleKey: "settings.sec.tex.glcm", fields: binFields("GLCM", { delta: true }) },
    { titleKey: "settings.sec.tex.glrlm", fields: binFields("GLRLM") },
    { titleKey: "settings.sec.tex.glszm", fields: binFields("GLSZM") },
    { titleKey: "settings.sec.tex.gldzm", fields: binFields("GLDZM") },
    { titleKey: "settings.sec.tex.ngtdm", fields: binFields("NGTDM", { delta: true }) },
    { titleKey: "settings.sec.tex.ngldm", fields: binFields("NGLDM", { delta: true, alpha: true }) },
    { titleKey: "settings.sec.tex.histogram", fields: binFields("HIST") },
    {
      titleKey: "settings.sec.tex.ivh",
      fields: [
        { key: "texture.USEORIGINAL_IVH_BOOL", labelKey: "settings.tex.ivhOriginal", type: "toggle", default: false },
        { key: "texture.BINCOUNT_IVH_BOOL", labelKey: "settings.tex.useBinCount", type: "toggle", default: true },
        { key: "texture.BINCOUNT_IVH_INT", labelKey: "settings.tex.binCount", type: "number", default: 16, min: 2, max: 256 },
        { key: "texture.BINWIDTH_IVH_DOUBLE", labelKey: "settings.tex.binWidth", type: "number", default: 0, min: 0, max: 100000 },
      ],
    },
    {
      titleKey: "settings.sec.tex.fractal",
      fields: [{ key: "texture.BOXSIZES_FRACTAL", labelKey: "settings.tex.boxSizes", type: "text", default: "2,3,4,6,8,12,16,32,64" }],
    },
    {
      // GLAM のアルゴリズムパラメータは RadiomicsJ の SettingParams 名をそのまま使う
      // （本家ドキュメントと引き当てられるようにするため。他の族の GRAPHY Properties 風命名とは形が違う）。
      titleKey: "settings.sec.tex.glam",
      fields: [
        ...binFields("GLAM"),
        {
          // 可視化マップではカーネル半径で頭打ちになる。0=カーネルから自動。
          key: "texture.INT_GLAM_maxRadius", labelKey: "settings.tex.glam.maxRadius",
          type: "number", default: 0, min: 0, max: 200, helpKey: "settings.tex.glam.maxRadius.help",
        },
        {
          key: "texture.BOOL_GLAM_boundaryCorrection", labelKey: "settings.tex.glam.boundaryCorrection",
          type: "toggle", default: true, helpKey: "settings.tex.glam.boundaryCorrection.help",
        },
        {
          key: "texture.INT_GLAM_maxReferenceVoxels", labelKey: "settings.tex.glam.maxReferenceVoxels",
          type: "number", default: 0, min: 0, max: 100000, helpKey: "settings.tex.glam.maxReferenceVoxels.help",
        },
        {
          key: "texture.INT_GLAM_numRandomisations", labelKey: "settings.tex.glam.numRandomisations",
          type: "number", default: 0, min: 0, max: 1000, helpKey: "settings.tex.glam.numRandomisations.help",
        },
        { key: "texture.LONG_GLAM_randomSeed", labelKey: "settings.tex.glam.randomSeed", type: "number", default: 42, min: 0, max: 2147483647 },
        { key: "texture.INT_GLAM_savitzkyGolayWindow", labelKey: "settings.tex.glam.sgWindow", type: "number", default: 7, min: 3, max: 51 },
        { key: "texture.INT_GLAM_savitzkyGolayPolynomial", labelKey: "settings.tex.glam.sgPolynomial", type: "number", default: 3, min: 1, max: 9 },
        { key: "texture.DOUBLE_GLAM_peakProminence", labelKey: "settings.tex.glam.peakProminence", type: "number", default: 4, min: 0, max: 100 },
        { key: "texture.INT_GLAM_maxLocalShellRadius", labelKey: "settings.tex.glam.maxLocalShellRadius", type: "number", default: 30, min: 2, max: 200 },
      ],
    },
  ],
};

// 中・右ボタンに割り当てられるツール（viewer/mouseBindings.ts）。
const MOUSE_TOOL_OPTIONS: FieldOption[] = [
  { value: "pan", labelKey: "settings.opt.mouse.pan" },
  { value: "zoom", labelKey: "settings.opt.mouse.zoom" },
  { value: "windowLevel", labelKey: "settings.opt.mouse.windowLevel" },
  { value: "none", labelKey: "settings.opt.mouse.none" },
];

// 戻る・進む（サイドボタン）: ドラッグのツールに加えて、クリックで実行する操作（viewer/mouseBindings.ts の MouseCommand）。
const MOUSE_SIDE_OPTIONS: FieldOption[] = [
  ...MOUSE_TOOL_OPTIONS,
  { value: "cmd:reset", labelKey: "settings.opt.mouse.cmd.reset" },
  { value: "cmd:fit", labelKey: "settings.opt.mouse.cmd.fit" },
  { value: "cmd:invert", labelKey: "settings.opt.mouse.cmd.invert" },
  { value: "cmd:flipH", labelKey: "settings.opt.mouse.cmd.flipH" },
  { value: "cmd:flipV", labelKey: "settings.opt.mouse.cmd.flipV" },
  { value: "cmd:rotate90", labelKey: "settings.opt.mouse.cmd.rotate90" },
  { value: "cmd:syncOn", labelKey: "settings.opt.mouse.cmd.syncOn" },
  { value: "cmd:syncOff", labelKey: "settings.opt.mouse.cmd.syncOff" },
  { value: "cmd:undo", labelKey: "settings.opt.mouse.cmd.undo" },
  { value: "cmd:redo", labelKey: "settings.opt.mouse.cmd.redo" },
];

export const SETTINGS_REGISTRY: CategoryDef[] = [
  {
    id: "general",
    labelKey: "settings.cat.general",
    icon: "⚙",
    sections: [
      {
        titleKey: "settings.sec.appearance",
        fields: [
          {
            key: "general.theme",
            labelKey: "settings.field.theme",
            type: "select",
            default: "system",
            options: [
              { value: "system", labelKey: "settings.opt.theme.system" },
              { value: "light", labelKey: "settings.opt.theme.light" },
              { value: "dark", labelKey: "settings.opt.theme.dark" },
            ],
          },
          // 言語は i18n コンテキストに直結（SettingsDialog で特別扱い）
          {
            key: "general.language",
            labelKey: "settings.field.language",
            type: "select",
            default: "ja",
            options: [
              { value: "ja", labelKey: "settings.opt.lang.ja" },
              { value: "en", labelKey: "settings.opt.lang.en" },
            ],
          },
          // 日付・時刻の書式は言語と同じく localStorage（SettingsDialog で特別扱い）。表示だけを変える
          {
            key: "general.dateFormat",
            labelKey: "settings.field.dateFormat",
            type: "select",
            default: DEFAULT_DATE_FORMAT,
            helpKey: "settings.field.dateFormat.help",
            options: DATE_FORMATS.map((f) => ({
              value: f,
              labelKey: "settings.opt.dateFormat",
              label: () => `${f}（${sampleDate(f)}）`,
            })),
          },
          {
            key: "general.timeFormat",
            labelKey: "settings.field.timeFormat",
            type: "select",
            default: DEFAULT_TIME_FORMAT,
            options: TIME_FORMATS.map((f) => ({
              value: f,
              labelKey: `settings.opt.timeFormat.${f}`,
              label: (t: TFn) => `${t(`settings.opt.timeFormat.${f}`)}（${sampleTime(f)}）`,
            })),
          },
        ],
      },
      {
        titleKey: "settings.sec.debug",
        fields: [
          {
            key: "general.debugMode",
            labelKey: "settings.field.debugMode",
            type: "toggle",
            default: false,
            helpKey: "settings.field.debugMode.help",
          },
        ],
      },
    ],
  },
  {
    // この PC の利用者（操作者）。認証はしない（自己申告）。キーは operator/operator.ts と backend の OperatorProfile。
    id: "operator",
    labelKey: "settings.cat.operator",
    icon: "👤",
    sections: [
      {
        titleKey: "settings.sec.operator",
        fields: [
          { key: "operator.name", labelKey: "operator.name", type: "text", default: "", helpKey: "operator.name.help", maxLength: 64 },
          { key: "operator.affiliation", labelKey: "operator.affiliation", type: "text", default: "", maxLength: 128 },
          {
            key: "operator.role", labelKey: "operator.role", type: "select", default: "", helpKey: "operator.role.help",
            options: [
              { value: "", labelKey: "operator.role.unspecified" },
              ...["PHYSICIAN", "RADIOLOGIC_TECHNOLOGIST", "MEDICAL_ASSISTANT", "CLERICAL_WORKER", "SCIENTIST"].map((r) => ({ value: r, labelKey: `report.role.${r}` })),
            ],
          },
        ],
      },
    ],
  },
  {
    // 画像オーバーレイ（4 隅の表示属性）はカスタムパネル OverlayConfigPanel で編集。
    id: "overlay",
    labelKey: "settings.cat.overlay",
    icon: "🅣",
    sections: [],
  },
  {
    // DICOM 送信先（Remote AE）はカスタムパネル RemoteAePanel で編集。
    id: "dicomSend",
    labelKey: "settings.cat.dicomSend",
    icon: "📡",
    sections: [],
  },
  {
    id: "qr",
    labelKey: "settings.cat.qr",
    icon: "🔎",
    sections: [
      {
        titleKey: "settings.sec.qr",
        fields: [
          {
            key: "qr.autoRefreshOnStartup",
            labelKey: "settings.field.qrAutoRefreshOnStartup",
            type: "toggle",
            default: false,
            helpKey: "settings.field.qrAutoRefreshOnStartup.help",
          },
          {
            key: "qr.autoRefreshIntervalSec",
            labelKey: "settings.field.qrAutoRefreshIntervalSec",
            type: "number",
            default: 60,
            min: 10,
            max: 3600,
            helpKey: "settings.field.qrAutoRefreshIntervalSec.help",
          },
          {
            key: "qr.largeRetrieveThreshold",
            labelKey: "settings.field.qrLargeRetrieveThreshold",
            type: "number",
            default: 500,
            min: 1,
            max: 100000,
            helpKey: "settings.field.qrLargeRetrieveThreshold.help",
          },
          {
            key: "dicom.webMoveDestAet",
            labelKey: "settings.field.webMoveDestAet",
            type: "text",
            default: "",
            helpKey: "settings.field.webMoveDestAet.help",
          },
        ],
      },
    ],
  },
  {
    id: "report",
    labelKey: "settings.cat.report",
    icon: "📝",
    sections: [
      {
        titleKey: "settings.sec.report",
        fields: [
          {
            key: "report.defaultType",
            labelKey: "settings.field.reportDefaultType",
            type: "select",
            default: "GENERAL",
            helpKey: "settings.field.reportDefaultType.help",
            options: [
              { value: "GENERAL", labelKey: "report.type.GENERAL" },
              { value: "IMAGING_DIAGNOSTIC", labelKey: "report.type.IMAGING_DIAGNOSTIC" },
              { value: "TECHNOLOGIST", labelKey: "report.type.TECHNOLOGIST" },
              { value: "MEASUREMENT", labelKey: "report.type.MEASUREMENT" },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "viewer",
    labelKey: "settings.cat.viewer",
    icon: "🖼",
    sections: [
      {
        titleKey: "settings.sec.viewer",
        fields: [
          { key: "viewer.invertScroll", labelKey: "settings.field.invertScroll", type: "toggle", default: false },
          {
            key: "viewer.showOverlay",
            labelKey: "settings.field.showOverlay",
            type: "toggle",
            default: true,
            helpKey: "settings.field.showOverlay.help",
          },
          {
            key: "viewer.petDefaultLut",
            labelKey: "settings.field.petLut",
            type: "lut",
            default: "",
            helpKey: "settings.field.petLut.help",
          },
          {
            key: "viewer.anatomicalOrientation",
            labelKey: "settings.field.anatomicalOrientation",
            type: "select",
            default: "auto",
            helpKey: "settings.field.anatomicalOrientation.help",
            options: [
              { value: "auto", labelKey: "settings.opt.anatomicalOrientation.auto" },
              { value: "biped", labelKey: "settings.opt.anatomicalOrientation.biped" },
              { value: "quadruped", labelKey: "settings.opt.anatomicalOrientation.quadruped" },
            ],
          },
          {
            key: "viewer.toolPanelDefault",
            labelKey: "settings.field.toolPanelDefault",
            type: "toggle",
            default: false,
            helpKey: "settings.field.toolPanelDefault.help",
          },
          { key: "viewer.defaultZoom", labelKey: "settings.field.defaultZoom", type: "number", default: 100, min: 10, max: 800 },
          { key: "viewer.cineFps", labelKey: "settings.field.cineFps", type: "number", default: 10, min: 1, max: 60 },
          {
            key: "viewer.hangingAutoApply",
            labelKey: "viewer2d.hanging.manage.auto",
            type: "toggle",
            default: false,
            helpKey: "viewer2d.hanging.manage.autoHelp",
          },
          {
            key: "viewer.priorAutoCompare",
            labelKey: "settings.field.priorAutoCompare",
            type: "toggle",
            default: false,
            helpKey: "settings.field.priorAutoCompare.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.mouse",
        fields: [
          {
            key: "mouse.middle",
            labelKey: "settings.field.mouseMiddle",
            type: "select",
            default: "pan",
            options: MOUSE_TOOL_OPTIONS,
            helpKey: "settings.field.mouseButtons.help",
          },
          { key: "mouse.right", labelKey: "settings.field.mouseRight", type: "select", default: "zoom", options: MOUSE_TOOL_OPTIONS },
          {
            key: "mouse.back",
            labelKey: "settings.field.mouseBack",
            type: "select",
            default: "none",
            options: MOUSE_SIDE_OPTIONS,
            helpKey: "settings.field.mouseSide.help",
          },
          { key: "mouse.forward", labelKey: "settings.field.mouseForward", type: "select", default: "none", options: MOUSE_SIDE_OPTIONS },
        ],
      },
      {
        titleKey: "settings.sec.roiMeasure",
        fields: [
          {
            key: "roi.defaultColor",
            labelKey: "settings.field.roiDefaultColor",
            type: "color",
            default: "#ffff00",
            helpKey: "settings.field.roiDefaultColor.help",
          },
          {
            key: "roi.defaultName",
            labelKey: "settings.field.roiDefaultName",
            type: "text",
            default: "",
            helpKey: "settings.field.roiDefaultName.help",
          },
          {
            key: "roi.defaultLineWidth",
            labelKey: "settings.field.roiDefaultLineWidth",
            type: "number",
            default: 1,
            min: 1,
            max: 10,
            helpKey: "settings.field.roiDefaultLineWidth.help",
          },
          {
            key: "roi.annotationFontSize",
            labelKey: "settings.field.roiAnnotationFontSize",
            type: "number",
            default: 14,
            min: 8,
            max: 48,
            helpKey: "settings.field.roiAnnotationFontSize.help",
          },
          {
            key: "roi.annotationFontFamily",
            labelKey: "settings.field.roiAnnotationFontFamily",
            type: "select",
            default: "default",
            options: [
              { value: "default", labelKey: "settings.opt.annotFont.default" },
              { value: "gothic", labelKey: "settings.opt.annotFont.gothic" },
              { value: "mincho", labelKey: "settings.opt.annotFont.mincho" },
              { value: "mono", labelKey: "settings.opt.annotFont.mono" },
            ],
          },
          // ROI 統計の表示（fw/roi-stats-design.md §5・§8）。
          // 1 本の列挙にせず 3 つの独立した軸にしてある（組み合わせで欲しい状態が全部作れる）。
          {
            key: "roi.statsPlacement",
            labelKey: "settings.field.roiStatsPlacement",
            type: "select",
            default: "beside",
            options: [
              { value: "beside", labelKey: "settings.opt.roiStats.beside" },
              { value: "corner", labelKey: "settings.opt.roiStats.corner" },
              { value: "off", labelKey: "settings.opt.roiStats.off" },
            ],
            helpKey: "settings.field.roiStatsPlacement.help",
          },
          {
            key: "roi.statsDetail",
            labelKey: "settings.field.roiStatsDetail",
            type: "select",
            default: "compact",
            options: [
              { value: "compact", labelKey: "settings.opt.roiStats.compact" },
              { value: "full", labelKey: "settings.opt.roiStats.full" },
              { value: "nameOnly", labelKey: "settings.opt.roiStats.nameOnly" },
            ],
            helpKey: "settings.field.roiStatsDetail.help",
          },
          {
            key: "roi.showName",
            labelKey: "settings.field.roiShowName",
            type: "toggle",
            default: false,
            helpKey: "settings.field.roiShowName.help",
          },
          {
            key: "roi.statsSelectedOnly",
            labelKey: "settings.field.roiStatsSelectedOnly",
            type: "toggle",
            default: false,
            helpKey: "settings.field.roiStatsSelectedOnly.help",
          },
          {
            key: "roi.excludePadding",
            labelKey: "settings.field.roiExcludePadding",
            type: "toggle",
            default: false,
            helpKey: "settings.field.roiExcludePadding.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.roiMask",
        fields: [
          {
            key: "viewer.maskFillOpacity",
            labelKey: "settings.field.maskFillOpacity",
            type: "number",
            default: 50,
            min: 0,
            max: 100,
            helpKey: "settings.field.maskFillOpacity.help",
          },
          {
            key: "viewer.maskOutlineWidth",
            labelKey: "settings.field.maskOutlineWidth",
            type: "number",
            default: 1,
            min: 0,
            max: 10,
            helpKey: "settings.field.maskOutlineWidth.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.seriesSync",
        fields: [
          {
            key: "viewer.coordinateSync",
            labelKey: "settings.field.coordinateSync",
            type: "toggle",
            default: true,
            helpKey: "settings.field.coordinateSync.help",
          },
          {
            key: "viewer.coordinateSyncMargin",
            labelKey: "settings.field.coordinateSyncMargin",
            type: "number",
            default: 2.5,
            min: 0,
            max: 100,
            helpKey: "settings.field.coordinateSyncMargin.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.slicer",
        fields: [
          {
            key: "slicer.interpolation",
            labelKey: "settings.field.slicerInterp",
            type: "select",
            default: "linear",
            options: [
              { value: "linear", labelKey: "settings.opt.interp.linear" },
              { value: "nearest", labelKey: "settings.opt.interp.nearest" },
            ],
            helpKey: "settings.field.slicerInterp.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.fusion",
        fields: [
          {
            key: "viewer.fusionOpacity",
            labelKey: "settings.field.fusionOpacity",
            type: "number",
            default: 50,
            min: 0,
            max: 100,
            helpKey: "settings.field.fusionOpacity.help",
          },
          {
            key: "viewer.fusionLut",
            labelKey: "settings.field.fusionLut",
            type: "text",
            default: "",
            helpKey: "settings.field.fusionLut.help",
          },
          {
            key: "viewer.fusionResample",
            labelKey: "settings.field.fusionResample",
            type: "select",
            default: "auto",
            helpKey: "settings.field.fusionResample.help",
            options: [
              { value: "auto", labelKey: "settings.opt.fusionResample.auto" },
              { value: "cpu", labelKey: "settings.opt.fusionResample.cpu" },
            ],
          },
        ],
      },
      {
        // 3D / MPR / Slicer / Curved MPR が共有するボリューム構築のメモリ上限
        // （fw/volume-memory-guard.md）。既定値は viewer/volumeMemory.ts と一致させること。
        titleKey: "settings.sec.volumeMemory",
        fields: [
          {
            key: "viewer.volumeMaxMb",
            labelKey: "settings.field.volumeMaxMb",
            type: "number",
            default: 2048,
            min: 128,
            max: 32768,
            helpKey: "settings.field.volumeMaxMb.help",
          },
          {
            key: "viewer.volumeWarnBeforeBuild",
            labelKey: "settings.field.volumeWarnBeforeBuild",
            type: "toggle",
            default: true,
            helpKey: "settings.field.volumeWarnBeforeBuild.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.viewer3d",
        fields: [
          {
            key: "viewer3d.background",
            labelKey: "settings.field.viewer3dBackground",
            type: "color",
            default: "#000000",
            helpKey: "settings.field.viewer3dBackground.help",
          },
          {
            key: "viewer3d.renderQuality",
            labelKey: "settings.field.viewer3dRenderQuality",
            type: "select",
            default: "auto",
            helpKey: "settings.field.viewer3dRenderQuality.help",
            options: [
              { value: "auto", labelKey: "settings.opt.viewer3dRenderQuality.auto" },
              { value: "full", labelKey: "settings.opt.viewer3dRenderQuality.full" },
            ],
          },
          {
            key: "viewer3d.initialWindow",
            labelKey: "settings.field.viewer3dInitialWindow",
            type: "select",
            default: "auto",
            helpKey: "settings.field.viewer3dInitialWindow.help",
            options: [
              { value: "auto", labelKey: "settings.opt.viewer3dInitialWindow.auto" },
              { value: "full", labelKey: "settings.opt.viewer3dInitialWindow.full" },
            ],
          },
          {
            key: "viewer3d.gpuMemoryMb",
            labelKey: "settings.field.viewer3dGpuMemoryMb",
            type: "number",
            default: 0,
            min: 0,
            max: 1048576,
            helpKey: "settings.field.viewer3dGpuMemoryMb.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.mpr",
        fields: [
          {
            key: "mpr.crosshairColorMode",
            labelKey: "settings.field.mprCrosshairColorMode",
            type: "select",
            default: "perPlane",
            options: [
              { value: "perPlane", labelKey: "settings.opt.mprCrosshair.perPlane" },
              { value: "single", labelKey: "settings.opt.mprCrosshair.single" },
            ],
            helpKey: "settings.field.mprCrosshairColorMode.help",
          },
          {
            key: "mpr.crosshairColor",
            labelKey: "settings.field.mprCrosshairColor",
            type: "color",
            default: "#ffffff",
          },
        ],
      },
    ],
  },
  {
    id: "data",
    labelKey: "settings.cat.data",
    icon: "🗂",
    sections: [
      {
        titleKey: "settings.sec.delete",
        fields: [
          { key: "data.confirmBeforeDelete", labelKey: "settings.field.confirmBeforeDelete", type: "toggle", default: true },
          {
            key: "data.deleteFilesOnDisk",
            labelKey: "settings.field.deleteFilesOnDisk",
            type: "toggle",
            default: true,
            helpKey: "settings.field.deleteFilesOnDisk.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.patientEdit",
        fields: [
          {
            key: "data.applyPatientEditToFiles",
            labelKey: "settings.field.applyPatientEditToFiles",
            type: "toggle",
            default: true,
            helpKey: "settings.field.applyPatientEditToFiles.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.displayStats",
        fields: [
          { key: "data.tableRowsPerPage", labelKey: "settings.field.tableRowsPerPage", type: "number", default: 100, min: 10, max: 1000 },
          { key: "data.statsRangeMonths", labelKey: "settings.field.statsRangeMonths", type: "number", default: 12, min: 1, max: 120 },
          {
            key: "data.volumeUnit",
            labelKey: "settings.field.volumeUnit",
            type: "select",
            default: "auto",
            options: [
              { value: "auto", labelKey: "settings.opt.volume.auto" },
              { value: "MB", labelKey: "settings.opt.volume.mb" },
              { value: "GB", labelKey: "settings.opt.volume.gb" },
            ],
          },
        ],
      },
    ],
  },
  {
    // 自動取り込みは専用パネル（監視フォルダの設定と状態）。SettingsDialog で特別扱い。standalone のみ動く。
    id: "importWatch",
    labelKey: "settings.cat.importWatch",
    icon: "📥",
    sections: [],
  },
  {
    // 自動削除は専用パネル（条件・試算・確認）。SettingsDialog で特別扱い。standalone のみ動く。
    id: "retention",
    labelKey: "settings.cat.retention",
    icon: "🗑",
    sections: [],
  },
  {
    // 事前取得は専用パネル（予約一覧の元・定時・取得の絞り込みと実行の状態）。SettingsDialog で特別扱い。standalone のみ動く。
    id: "prefetch",
    labelKey: "settings.cat.prefetch",
    icon: "⏬",
    sections: [],
  },
  {
    // 自動化（レシピ）は専用パネル（取り寄せ → 送信のレシピの作成・実行）。SettingsDialog で特別扱い。standalone のみ動く。
    id: "recipe",
    labelKey: "settings.cat.recipe",
    icon: "🔁",
    sections: [],
  },
  {
    // 施設の資料（リンク集・参照カードの設定ファイル）は専用パネル（ファイルの場所と読み込みの状態）。SettingsDialog で特別扱い。
    id: "facility",
    labelKey: "settings.cat.facility",
    icon: "📚",
    sections: [],
  },
  {
    // 電子カルテ連携は専用パネル（監視するファイル・自動で開く・過去検査の取り込みと状態）。SettingsDialog で特別扱い。standalone のみ動く。
    id: "emr",
    labelKey: "settings.cat.emr",
    icon: "🏥",
    sections: [],
  },
  {
    id: "dicom",
    labelKey: "settings.cat.dicom",
    icon: "🌐",
    sections: [
      {
        titleKey: "settings.sec.localAe",
        fields: [
          {
            key: "dicom.localAeTitle",
            labelKey: "settings.field.localAeTitle",
            type: "text",
            default: "GRAPHYNEXT",
            helpKey: "settings.field.localAeTitle.help",
          },
          {
            key: "dicom.localAePort",
            labelKey: "settings.field.localAePort",
            type: "number",
            default: 11112,
            min: 1,
            max: 65535,
            helpKey: "settings.field.localAePort.help",
          },
          {
            key: "dicom.localAeBindAddress",
            labelKey: "settings.field.localAeBindAddress",
            type: "text",
            default: "0.0.0.0",
            helpKey: "settings.field.localAeBindAddress.help",
          },
          {
            key: "dicom.discovery.advertise",
            labelKey: "settings.field.discoveryAdvertise",
            type: "toggle",
            default: false,
            helpKey: "settings.field.discoveryAdvertise.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.scpQr",
        fields: [
          {
            key: "dicom.scpQrEnabled",
            labelKey: "settings.field.scpQrEnabled",
            type: "toggle",
            default: false,
            helpKey: "settings.field.scpQrEnabled.help",
          },
          {
            key: "dicom.scpQrAllowAll",
            labelKey: "settings.field.scpQrAllowAll",
            type: "toggle",
            default: false,
            helpKey: "settings.field.scpQrAllowAll.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.receiveCompress",
        fields: [
          {
            key: "dicom.receiveCompress",
            labelKey: "settings.field.receiveCompress",
            type: "select",
            default: "off",
            helpKey: "settings.field.receiveCompress.help",
            options: [
              { value: "off", labelKey: "settings.opt.receiveCompress.off" },
              { value: "jpegls", labelKey: "settings.opt.receiveCompress.jpegls" },
            ],
          },
        ],
      },
      {
        titleKey: "settings.sec.pacs",
        fields: [
          {
            key: "dicom.pacsUiUrl",
            labelKey: "settings.field.pacsUiUrl",
            type: "text",
            default: "",
            helpKey: "settings.field.pacsUiUrl.help",
          },
        ],
      },
      {
        titleKey: "settings.sec.externalOpen",
        fields: [
          {
            key: "external.openEnabled",
            labelKey: "settings.field.externalOpenEnabled",
            type: "toggle",
            default: true,
            helpKey: "settings.field.externalOpenEnabled.help",
          },
          {
            key: "external.openConfirm",
            labelKey: "settings.field.externalOpenConfirm",
            type: "toggle",
            default: false,
            helpKey: "settings.field.externalOpenConfirm.help",
          },
        ],
      },
    ],
  },
  TEXTURE_CATEGORY,
  {
    // セキュリティは専用パネル（実行時の値を確認）。SettingsDialog で特別扱い。
    id: "security",
    labelKey: "settings.cat.security",
    icon: "🔒",
    sections: [],
  },
  {
    // モニター診断は専用パネル（表示環境の一覧＋目視テストパターン）。SettingsDialog で特別扱い。
    id: "monitor",
    labelKey: "settings.cat.monitor",
    icon: "🖥️",
    sections: [],
  },
  {
    // 描画環境（GPU 名・ソフトウェア描画か・3D テクスチャ上限）は専用パネル。SettingsDialog で特別扱い。
    // 設計: fw/render-environment-design.md
    id: "renderEnv",
    labelKey: "settings.cat.renderEnv",
    icon: "🧪",
    sections: [],
  },
  {
    // 外部 AI は専用パネル。**設定を通常の設定（backend）に載せない**
    // ——H2 の平文行になり GET /api/settings が全件返すため。提供元・接続先・モデルは
    // Electron main の ai-providers.json、鍵は safeStorage（fw/ai-routing-design.md §4.1）。
    id: "ai",
    labelKey: "settings.cat.ai",
    icon: "✨",
    sections: [],
  },
  {
    // プラグインが申告したモデルの台帳。専用パネル AiModelsPanel。
    id: "aiModels",
    labelKey: "settings.cat.aiModels",
    icon: "📋",
    sections: [],
  },
  {
    // 外部の計算機（Jupyter Server）も専用パネル。AI と同じ理由で backend の設定に載せない
    // ——接続先は Electron main の compute-endpoints.json、トークンは safeStorage
    // （fw/remote-compute-design.md §4）。
    id: "compute",
    labelKey: "settings.cat.compute",
    icon: "🧮",
    sections: [],
  },
  {
    // 外部 AI クライアント（MCP）の接続も専用パネル。設定は main の userData/mcp.json（backend に載せない）。
    // オンにするときの確認は main が描く。メインの窓以外からは読み書きできない。
    id: "mcp",
    labelKey: "settings.cat.mcp",
    icon: "🔌",
    sections: [],
  },
  {
    // 機能の使用回数（この端末の中だけ）も専用パネル。設定と記録は main の userData（backend に載せない）。
    id: "usage",
    labelKey: "settings.cat.usage",
    icon: "📊",
    sections: [],
  },
  {
    // プラグイン（導入・有効無効・削除）は専用パネル（/api/plugin-manager/*）。SettingsDialog で特別扱い。
    id: "plugins",
    labelKey: "settings.cat.plugins",
    icon: "🧩",
    sections: [],
  },
  {
    // 情報（バージョン等）は専用パネル（/api/status を表示）。SettingsDialog で特別扱い。
    id: "about",
    labelKey: "settings.cat.about",
    icon: "ℹ️",
    sections: [],
  },
];
