/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "aiModels." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "aiModels.loading": "読み込んでいます…",
  "aiModels.loadError": "モデルの一覧を読めませんでした。バックエンドが動いているかを確かめて、開き直してください（{{error}}）",
  "aiModels.saveError": "変更を保存できませんでした（{{error}}）",
  "aiModels.confirmedOnly": "商用利用できると確認済みのモデルだけ使う",
  "aiModels.confirmedOnly.default": "（初期値: オフ）",
  "aiModels.empty": "モデルを申告しているプラグインはまだありません。モデルを申告するプラグインを入れると、ここに並びます。",
  "aiModels.col.model": "モデル",
  "aiModels.col.license": "重みのライセンス",
  "aiModels.col.commercial": "商用利用",
  "aiModels.col.modalities": "対象",
  "aiModels.col.gpu": "必要 GPU",
  "aiModels.status.CONFIRMED": "確認済み",
  "aiModels.status.NONCOMMERCIAL": "非商用",
  "aiModels.status.UNCONFIRMED": "未確認",
  "aiModels.unknown": "未確認",
  "aiModels.changed": "版か重みが変わったため未確認に戻りました",
  "aiModels.confirmButton": "確認…",
  "aiModels.withdraw": "確認を取り下げる",
  "aiModels.detail.plugin": "プラグイン",
  "aiModels.detail.modelId": "モデル ID",
  "aiModels.detail.capabilities": "能力名",
  "aiModels.detail.codeLicense": "コードのライセンス",
  "aiModels.detail.inputs": "入力の条件",
  "aiModels.detail.outputs": "出力の種類",
  "aiModels.detail.trainingData": "学習データの出所",
  "aiModels.detail.weightsSha256": "重みの SHA-256",
  "aiModels.detail.terms": "確かめた条文の場所",
  "aiModels.detail.confirmed": "確かめた人・日時",
  "aiModels.note": "行を開くと、コードのライセンス・入力の条件・出力の種類・学習データの出所・根拠の場所が出ます。内容はプラグインの申告で、本体は確かめていません。分からない欄は「未確認」です。",
  "aiModels.confirm.title": "商用利用できると確認済みにする",
  "aiModels.confirm.terms": "確かめた条文の場所（必須）",
  "aiModels.confirm.date": "確かめた日",
  "aiModels.confirm.by": "確かめた人",
  "aiModels.confirm.note": "モデルの版か重みが変わると「未確認」に戻ります。法務の確認の代わりにはなりません。",
  "aiModels.confirm.ok": "確認済みにする",
};
export default dict;
