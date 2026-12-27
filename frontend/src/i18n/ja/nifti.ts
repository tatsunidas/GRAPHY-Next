/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "nifti." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "nifti.warn.analyze": "⚠ ANALYZE 7.5 には患者座標が無いため、向きを軸位断として合成しました。表示される向きは元データの向きではありません（面内・スライス間隔は正しい値です。orient の欄は解釈がソフトごとに異なるので使っていません）。",
  "nifti.section": "NIfTI（DICOM へ変換して取り込み）",
  "nifti.modality": "モダリティ",
  "nifti.unit": "値の単位",
  "nifti.unit.none": "単位なし",
  "nifti.unit.suv": "SUV（体重）",
  "nifti.unit.bqml": "Bq/ml",
  "nifti.unit.mm2s": "mm²/s（ADC など）",
  "nifti.unit.ms": "ms（T1・T2 など）",
  "nifti.unit.hu": "HU",
  "nifti.unit.other": "その他（UCUM）",
  "nifti.unit.otherPlaceholder": "例: 10*-3.mm2/s",
  "nifti.unit.invalid": "値の単位を入力してください（UCUM・16 文字以内・\\ は使えません）。",
  "nifti.metadata": "サイドカー JSON",
  "nifti.metadata.pick": "JSON を選ぶ",
  "nifti.metadata.none": "（なし）",
  "nifti.phases": "時相",
  "nifti.result": "NIfTI {{files}} 件を変換し、{{instances}} 枚を取り込みました（JSON から {{metadata}} 項目）。",
  "nifti.warn.synthesized": "⚠ このファイルは患者座標（qform/sform）を持たないため、向きを軸位断として合成しました。表示される向きは元データの向きではありません（面内・スライス間隔は正しい値です）。",
  "nifti.warn.spacing": "このファイルは向きの行列に実寸が入っていないため、スペーシングを pixdim から採りました（{{detail}}）。容積・スライス厚を使う解析の前に確認してください。",
};
export default dict;
