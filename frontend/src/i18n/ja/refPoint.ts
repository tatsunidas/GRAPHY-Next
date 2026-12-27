/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "refPoint." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "refPoint.start": "目印を打つ",
  "refPoint.stop": "目印を終了",
  "refPoint.hint": "表面をクリックすると目印を追加します。目印をクリックすると 2D をその位置へ移します。",
  "refPoint.no2d": "2D ビューアでこのシリーズを開くと、目印を使えます。",
  "refPoint.noSpace": "このボリュームは患者座標系が分からない（または複数シリーズの連結の）ため、目印を使えません。",
  "refPoint.vrOnly": "目印を打てるのは VR 表示だけです（既にある目印のクリックは使えます）。",
  "refPoint.rotatedObject": "この物体は回転後に追加されたため、ボリュームと向きが合っていません。打てません。",
  "refPoint.rename": "名前を変更",
  "refPoint.delete": "削除",
  "refPoint.fail.series-not-open": "2D ビューアでこのシリーズ（同じチャンネル・時相）を開いてください。",
  "refPoint.fail.blocked": "2D が厚み付き・再構成の表示中は追加できません。元のスライス表示に戻してください。",
  "refPoint.fail.outOfRange": "2D に出ているスライス範囲の外です。",
  "refPoint.fail.forMismatch": "2D の座標系が一致しないため追加できません。",
  "refPoint.fail.failed": "目印を追加できませんでした。",
};
export default dict;
