/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "scissors." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "scissors.title": "Scissors",
  "scissors.shape": "Shape",
  "scissors.shape.rect": "Rectangle",
  "scissors.shape.circle": "Circle",
  "scissors.shape.sphere": "Sphere",
  "scissors.op": "Operation",
  "scissors.op.fill": "Fill",
  "scissors.op.erase": "Erase",
  "scissors.target": "Target segment",
  "scissors.sphereNote": "A sphere also reaches neighbouring slices (volume).",
};
export default dict;
