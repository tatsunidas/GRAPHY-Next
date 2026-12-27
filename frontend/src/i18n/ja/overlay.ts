/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "overlay." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "overlay.help": "各隅に最大5項目を DICOM タグ番号で設定します（例 00100010、または AGE）。タグ名は自動表示されます。各値は最大{{max}}文字に切り詰めます。属性が無い項目は非表示になります。項目には見出し（最大{{label}}文字）を付けられ、「見出し: 値」で表示します。モダリティごとの専用設定を作ると、そのモダリティの画像では 4 隅が専用の設定に置き換わります。",
  "overlay.fontSize": "文字サイズ（全体）",
  "overlay.fontSize.help": "画像の四隅の文字の大きさ（8〜32px）。空欄なら既定の 12px。",
  "overlay.target": "対象",
  "overlay.target.common": "共通（既定）",
  "overlay.target.other": "その他…",
  "overlay.modalityEnable": "{{modality}} 専用の設定を使う",
  "overlay.customized": "専用の設定あり: {{list}}",
  "overlay.label": "見出し",
  "overlay.tagPick": "タグを検索して選ぶ",
  "overlay.tagSearch.title": "タグを検索（DICOM 標準辞書）",
  "overlay.tagSearch.placeholder": "名前または番号（例 kvp、0018,0060）",
  "overlay.tagSearch.count": "{{total}} 件",
  "overlay.tagSearch.more": "{{total}} 件のうち先頭の {{shown}} 件を表示。絞り込んでください",
  "overlay.tagSearch.none": "該当するタグがありません",
  "overlay.tagSearch.error": "辞書を読めませんでした。タグ番号は直接入力できます",
  "overlay.tagSearch.age": "（生年月日と検査日から計算した年齢）",
  "overlay.tagSearch.close": "閉じる",
  "overlay.corner.tl": "左上",
  "overlay.corner.tr": "右上",
  "overlay.corner.bl": "左下",
  "overlay.corner.br": "右下",
  "overlay.reset": "デフォルトに戻す",
};
export default dict;
