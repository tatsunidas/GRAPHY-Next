/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "consent." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "consent.title": "利用条件の確認",
  "consent.intro": "GRAPHY-Next は研究・教育用のソフトウェアです。ご利用の前に次の点をご確認ください。",
  "consent.point1": "医療機器ではありません。",
  "consent.point2": "診断・治療方針の決定には用いないでください。",
  "consent.point3": "解析結果・AI・プラグインの出力は、診断用に検証されたものではありません。",
  "consent.point4": "計測値や結果の最終的な判断は、利用者の責任で行ってください。",
  "consent.hint": "「利用条件」はいつでも Help メニューから読み返せます。",
  "consent.accept": "同意して使う",
  "consent.decline": "同意しない",
  "consent.declined": "同意いただけない場合は、このウィンドウを閉じてください。",
  "consent.saveFailed": "同意を記録できませんでした。もう一度お試しください。",
};
export default dict;
