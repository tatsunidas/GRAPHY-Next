/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wlPreset." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wlPreset.title": "W/L プリセットの編集",
  "wlPreset.new": "新規",
  "wlPreset.edit": "編集",
  "wlPreset.delete": "削除",
  "wlPreset.reset": "既定に戻す",
  "wlPreset.name": "名前",
  "wlPreset.wl": "ウィンドウレベル (WL)",
  "wlPreset.ww": "ウィンドウ幅 (WW)",
  "wlPreset.newTitle": "プリセットを追加",
  "wlPreset.editTitle": "プリセットを編集",
  "wlPreset.empty": "プリセットがありません。",
  "wlPreset.nameRequired": "名前を入力してください。",
  "wlPreset.invalidNum": "WL は数値、WW は 0 より大きい数値を入力してください（両方を空にすると、値が未設定の枠になります）。",
  "wlPreset.confirmDelete": "選択したプリセットを削除しますか？",
  "wlPreset.confirmReset": "すべてのプリセットを既定に戻しますか？",
  "wlPreset.modality": "モダリティ",
  "wlPreset.modality.all": "すべて",
  "wlPreset.filter": "表示するモダリティ",
  "wlPreset.filter.all": "全部を表示",
  "wlPreset.key": "キー",
  "wlPreset.key.none": "なし",
  "wlPreset.unset": "未設定",
  "wlPreset.moveKey": "{{key}} は「{{name}}」（{{modality}}）に割り当てています。こちらに移しますか？",
  "wlPreset.ptHint": "PT を指定したプリセットの値は、画面の W/L と同じ単位です（SUV 校正済みの画像では SUV）。「すべて」のプリセットの値は、画像のモダリティ値です。",
};
export default dict;
