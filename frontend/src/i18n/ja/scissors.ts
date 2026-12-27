/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "scissors." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "scissors.title": "Scissors",
  "scissors.shape": "形",
  "scissors.shape.rect": "矩形",
  "scissors.shape.circle": "円",
  "scissors.shape.sphere": "球",
  "scissors.op": "操作",
  "scissors.op.fill": "塗る",
  "scissors.op.erase": "消す",
  "scissors.target": "対象 segment",
  "scissors.sphereNote": "球は前後のスライスにも及びます（ボリューム）。",
};
export default dict;
