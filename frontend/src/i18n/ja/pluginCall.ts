/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginCall." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // H80: プラグイン間の呼び出し（確認の窓・エラー文は「何が起きた・原因・次の一手」）
  "pluginCall.title": "「{{caller}}」が「{{target}}」の機能を呼び出します",
  "pluginCall.what": "サービス {{service}}（能力 {{capability}}）を実行します。",
  "pluginCall.imageNote": "画像を外部の計算機へ送る場合は、実際に送る前に別の画面でもう一度確認します。",
  "pluginCall.remember": "このセッションでは、この組み合わせを聞き直さない",
  "pluginCall.allow": "呼び出す",
  "pluginCall.err.permission-denied": "「{{caller}}」は他のプラグインを呼べません。権限 plugin-call が宣言されていません。プラグインの作者に plugin.json への追加を依頼してください。",
  "pluginCall.err.depth-exceeded": "呼び出しの連鎖が深すぎます（上限は 2 段）。プラグインの設計を見直してください。",
  "pluginCall.err.cycle": "同じプラグイン（{{target}}）を連鎖の中で 2 度呼ぼうとしたため止めました。呼び出しの設計を見直してください。",
  "pluginCall.err.not-callable": "「{{target}}」は、この機能の呼び出しを「{{caller}}」に許可していません（または入っていません）。{{target}} を導入・更新するか、作者に callableBy への追加を依頼してください。",
  "pluginCall.err.unknown-service": "「{{target}}」に、サービス {{service}} がありません。版が古い可能性があります。更新してから、もう一度お試しください。",
  "pluginCall.err.contract-not-declared": "呼び出し元が、能力 {{capability}} の契約の範囲を宣言していません。呼び出し元の plugin.json の requires に追加してください。",
  "pluginCall.err.contract-mismatch": "「{{target}}」{{version}} の契約 {{contract}} は、呼び出し元が必要とする範囲 {{need}} に合いません（{{reason}}）。両方のプラグインを更新するか、対応する版に戻してください。",
  "pluginCall.err.bad-args": "呼び出しの引数が宣言と合いません（{{detail}}）。呼び出し元プラグインの更新を確認してください。",
  "pluginCall.err.cancelled": "「{{target}}」の呼び出しを取り消しました。必要なら、もう一度実行して［呼び出す］を押してください。",
  "pluginCall.err.unavailable": "「{{target}}」の機能を読み込めませんでした。プラグインを再導入するか、本体を再起動してください。",
  "pluginCall.err.timeout": "「{{target}}」の処理が時間内に終わりませんでした。しばらくしてから、もう一度お試しください。",
  "pluginCall.err.effect-violation": "「{{target}}」が、宣言した範囲を超えて本体の機能を使おうとしたため止めました。プラグインの更新を確認してください。",
  "pluginCall.err.plugin-error": "「{{target}}」の処理でエラーが起きました。入力を確かめ、続くようなら作者に連絡してください。",
  "pluginCall.err.bad-result": "「{{target}}」の結果が JSON でない、または大きすぎるため受け取りませんでした。プラグインの更新を確認してください。",
  "pluginCall.err.model-not-confirmed": "「{{target}}」は使えません。使うモデルが商用利用の確認済みではなく、「確認済みのモデルだけ使う」がオンです。環境設定の「AI モデル」で条文を確かめて確認済みにするか、別の提供側を選んでください。",
};
export default dict;
